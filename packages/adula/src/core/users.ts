import { subject } from '@casl/ability'
import type { Knex } from 'knex'
import { ActorStore } from '../auth/actor_store.js'
import { buildAbility } from '../auth/ability.js'
import { ResourceRegistry } from '../resource/registry.js'
import { AdulaError } from '../admin/errors.js'
import { logActivity, pageLimit } from './activity.js'
import { administrationGuard } from './administration_guard.js'
import { escapeLike } from './like.js'
import { avatarUrlFor, avatarVersionColumn } from './user_avatars.js'
import { canSignIn, signInEnabledSql } from './sign_in.js'

export type UserRoleAssignment = {
  id: number
  roleId: number
  role: string
  orgUnitId: number | null
  orgUnit: string | null
}
export type UserOrgUnit = { id: number; name: string; path: string }
/**
 * Whether a person can sign in (ADR 058): `enabled`; `none`, a person without sign-in;
 * `invited`, without sign-in and with a pending invitation; `disabled`, inactive in the
 * organization whatever their sign-in.
 */
export type SignInStatus = 'enabled' | 'none' | 'invited' | 'disabled'
export type UserSummary = {
  id: number
  fullName: string | null
  /** The user's versioned picture URL, or null without one (ADR 050). */
  avatarUrl?: string | null
  /** The sign-in e-mail; empty for a person stored without one (ADR 058). */
  email: string
  disabledAt: string | null
  /**
   * Whether the person can sign in (ADR 058). UsersAdmin always sets it; optional so code
   * that builds a summary itself keeps compiling.
   */
  signIn?: SignInStatus
  roles: UserRoleAssignment[]
  orgUnits: UserOrgUnit[]
}
export type UserPage = { data: UserSummary[]; nextCursor: number | null }

const RESOURCE = 'core.users'
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const migrationMissing = () =>
  new AdulaError(
    409,
    'E_PERSON_MIGRATION',
    'لم تُنفَّذ هجرة الأشخاص بعد: انسخ database/migrations/1790000004000_users_sign_in.ts من نظام جديد ثم شغّل node ace migration:run'
  )

/** Whether the project's users table has the person columns of ADR 058 §8. */
async function personSchema(db: Knex) {
  const result = await db.raw(
    `SELECT
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = current_schema() AND table_name = 'users'
                 AND column_name = 'sign_in_enabled') AS sign_in,
       NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = current_schema() AND table_name = 'users'
                     AND column_name IN ('email', 'password') AND is_nullable = 'NO') AS optional`
  )
  const row = result.rows[0]
  return Boolean(row.sign_in && row.optional)
}

/** The users columns a summary reads; `sign_in_enabled` reads true before its migration. */
function summaryColumns(db: Knex) {
  return [
    'id',
    'email',
    'full_name',
    'disabled_at',
    db.raw(`${signInEnabledSql('users')} as sign_in_enabled`),
    avatarVersionColumn(db, 'users.id'),
  ]
}

/** Host applications own the users table; AdulaJS expects id, email, full_name and disabled_at. */
export class UsersAdmin {
  constructor(private db: Knex) {}

  async list(
    options: { search?: string; cursor?: number; limit?: number } = {}
  ): Promise<UserPage> {
    const limit = pageLimit(options.limit)
    const query = this.db('users')
      .select(...summaryColumns(this.db))
      .orderBy('id')
      .limit(limit + 1)
    const search = options.search?.trim()
    if (search) {
      const pattern = `%${escapeLike(search)}%`
      query.where((where) => where.whereILike('email', pattern).orWhereILike('full_name', pattern))
    }
    if (options.cursor) query.where('id', '>', options.cursor)
    const rows = await query
    const page = rows.slice(0, limit)
    const data = await this.hydrate(page)
    return { data, nextCursor: rows.length > limit ? page[page.length - 1].id : null }
  }

  async get(id: number): Promise<UserSummary> {
    const [user] = await this.hydrate([await this.find(this.db, id)])
    return user
  }

  async assignRole(
    actorId: number,
    userId: number,
    roleId: number,
    orgUnitId: number | null = null
  ) {
    return this.db.transaction(async (trx) => {
      const verifyAccess = await administrationGuard(trx, actorId)
      await this.find(trx, userId)
      const role = await trx('roles').where('id', roleId).first()
      if (!role) throw new AdulaError(404, 'E_ROLE_NOT_FOUND', 'الدور غير موجود')
      if (orgUnitId !== null && !(await trx('org_units').where('id', orgUnitId).first()))
        throw new AdulaError(404, 'E_ORG_NOT_FOUND', 'الوحدة التنظيمية غير موجودة')
      const duplicate = await trx('user_roles')
        .where({ user_id: userId, role_id: roleId })
        .andWhere((where) =>
          orgUnitId === null
            ? where.whereNull('org_unit_id')
            : where.where('org_unit_id', orgUnitId)
        )
        .first()
      if (duplicate) throw new AdulaError(409, 'E_ROLE_ASSIGNED', 'هذا الدور مسند بالفعل')
      const [row] = await trx('user_roles')
        .insert({ user_id: userId, role_id: roleId, org_unit_id: orgUnitId })
        .returning('id')
      await verifyAccess()
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: userId,
        actorId,
        action: 'assign_role',
        changes: { roleId, role: role.name, orgUnitId },
      })
      return row.id as number
    })
  }

  async removeRole(actorId: number, userId: number, assignmentId: number) {
    return this.db.transaction(async (trx) => {
      const verifyAccess = await administrationGuard(trx, actorId)
      const [row] = await trx('user_roles')
        .where({ id: assignmentId, user_id: userId })
        .delete()
        .returning('*')
      if (!row) throw new AdulaError(404, 'E_ROLE_NOT_ASSIGNED', 'الإسناد غير موجود')
      await verifyAccess()
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: userId,
        actorId,
        action: 'remove_role',
        changes: { roleId: row.role_id, orgUnitId: row.org_unit_id },
      })
    })
  }

  async assignOrgUnit(actorId: number, userId: number, orgUnitId: number) {
    return this.db.transaction(async (trx) => {
      await this.find(trx, userId)
      const unit = await trx('org_units').where('id', orgUnitId).first()
      if (!unit) throw new AdulaError(404, 'E_ORG_NOT_FOUND', 'الوحدة التنظيمية غير موجودة')
      if (await trx('user_org_units').where({ user_id: userId, org_unit_id: orgUnitId }).first())
        throw new AdulaError(409, 'E_MEMBERSHIP_EXISTS', 'المستخدم عضو في هذه الوحدة بالفعل')
      await trx('user_org_units').insert({ user_id: userId, org_unit_id: orgUnitId })
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: userId,
        actorId,
        action: 'assign_org_unit',
        changes: { orgUnitId, orgUnit: unit.name },
      })
    })
  }

  async removeOrgUnit(actorId: number, userId: number, orgUnitId: number) {
    return this.db.transaction(async (trx) => {
      const removed = await trx('user_org_units')
        .where({ user_id: userId, org_unit_id: orgUnitId })
        .delete()
      if (!removed) throw new AdulaError(404, 'E_MEMBERSHIP_NOT_FOUND', 'العضوية غير موجودة')
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: userId,
        actorId,
        action: 'remove_org_unit',
        changes: { orgUnitId },
      })
    })
  }

  async disable(actorId: number, userId: number) {
    if (actorId === userId)
      throw new AdulaError(422, 'E_SELF_DISABLE', 'لا يمكنك تعطيل حسابك الحالي')
    return this.db.transaction(async (trx) => {
      const verifyAccess = await administrationGuard(trx, actorId)
      await this.find(trx, userId)
      await trx('users')
        .where('id', userId)
        .whereNull('disabled_at')
        .update({ disabled_at: trx.fn.now() })
      await verifyAccess()
      await logActivity(trx, { resource: RESOURCE, recordId: userId, actorId, action: 'disable' })
    })
  }

  async enable(actorId: number, userId: number) {
    return this.db.transaction(async (trx) => {
      await this.find(trx, userId)
      await trx('users').where('id', userId).update({ disabled_at: null })
      await logActivity(trx, { resource: RESOURCE, recordId: userId, actorId, action: 'enable' })
    })
  }

  /** Whether the actor may add persons: `core.users: create`, deployment-wide (ADR 058 §2). */
  async canCreatePerson(actorId: number): Promise<boolean> {
    const user = await this.db('users')
      .where('id', actorId)
      .first('disabled_at', this.db.raw(`${signInEnabledSql('users')} as sign_in_enabled`))
    if (!canSignIn(user)) return false
    const actor = await new ActorStore(this.db, new ResourceRegistry()).load(actorId)
    return buildAbility(actor.rules).can('create', subject(RESOURCE, {}))
  }

  /**
   * Adds a person without sign-in (ADR 058 §2): a name and an optional e-mail, no password.
   * Units and roles are then assigned with the existing calls; sign-in is activated by an
   * invitation naming the person. 409 E_PERSON_MIGRATION before the users migration runs.
   */
  async createPerson(actorId: number, input: { fullName: unknown; email?: unknown }) {
    const fullName = typeof input.fullName === 'string' ? input.fullName.trim() : ''
    const raw = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    const email = raw || null
    if (!fullName || fullName.length > 120)
      throw new AdulaError(422, 'E_PERSON_INPUT', 'أدخل اسم الشخص (120 حرفًا على الأكثر)')
    if (email && (email.length > 254 || !EMAIL.test(email)))
      throw new AdulaError(422, 'E_PERSON_INPUT', 'أدخل بريدًا إلكترونيًا صحيحًا أو اتركه فارغًا')
    if (!(await personSchema(this.db))) throw migrationMissing()
    return this.db.transaction(async (trx) => {
      if (!(await new UsersAdmin(trx).canCreatePerson(actorId)))
        throw new AdulaError(403, 'E_FORBIDDEN', 'ليس لديك صلاحية إضافة الأشخاص')
      if (email) {
        // The same lock invitations take, so the uniqueness check is not raced by an acceptance.
        await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [email])
        if (await trx('users').whereRaw('lower(email) = ?', [email]).first('id'))
          throw new AdulaError(409, 'E_USER_EXISTS', 'يوجد شخص بهذا البريد بالفعل')
      }
      const [row] = await trx('users')
        .insert({
          full_name: fullName,
          email,
          password: null,
          sign_in_enabled: false,
          created_at: trx.fn.now(),
          updated_at: trx.fn.now(),
        })
        .returning('id')
      const id = Number(row.id)
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: id,
        actorId,
        action: 'person_created',
        changes: { fullName, email },
      })
      return id
    })
  }

  /**
   * Stops a person's sign-in and keeps them in units, roles and records (ADR 058 §5). Ends
   * pending invitations naming them; the host ends sessions and tokens, as for disabling.
   * Refuses the actor's own row and, through the administration guard, the last
   * administrator.
   */
  async stopSignIn(actorId: number, userId: number) {
    if (actorId === userId) throw new AdulaError(422, 'E_SELF_SIGN_IN', 'لا يمكنك إيقاف دخولك أنت')
    if (!(await personSchema(this.db))) throw migrationMissing()
    return this.db.transaction(async (trx) => {
      const verifyAccess = await administrationGuard(trx, actorId)
      await this.find(trx, userId)
      // Serializes with an invitation's acceptance, which locks the same row.
      await trx('users').where('id', userId).forUpdate().first('id')
      const changed = await trx('users')
        .where({ id: userId, sign_in_enabled: true })
        .update({ sign_in_enabled: false, updated_at: trx.fn.now() })
      const invitations = Number(
        await trx('user_invitations').where('user_id', userId).whereNull('accepted_at').delete()
      )
      await verifyAccess()
      if (changed || invitations)
        await logActivity(trx, {
          resource: RESOURCE,
          recordId: userId,
          actorId,
          action: 'sign_in_stopped',
          changes: { invitations },
        })
    })
  }

  private async find(db: Knex, id: number) {
    const user = await db('users')
      .select(...summaryColumns(db))
      .where('id', id)
      .first()
    if (!user) throw new AdulaError(404, 'E_USER_NOT_FOUND', 'المستخدم غير موجود')
    return user
  }

  private async hydrate(rows: Record<string, unknown>[]): Promise<UserSummary[]> {
    if (!rows.length) return []
    const ids = rows.map((row) => row.id as number)
    const roles = await this.db('user_roles as ur')
      .join('roles as r', 'r.id', 'ur.role_id')
      .leftJoin('org_units as o', 'o.id', 'ur.org_unit_id')
      .whereIn('ur.user_id', ids)
      .select(
        'ur.id',
        'ur.user_id',
        'ur.role_id',
        'r.name as role',
        'ur.org_unit_id',
        'o.name as org_unit'
      )
      .orderBy(['r.name', 'ur.id'])
    // A person without sign-in with a live invitation naming them is «مدعو» (ADR 058 §1).
    const invited = new Set<number>()
    if (await this.db.schema.hasColumn('user_invitations', 'user_id'))
      for (const row of await this.db('user_invitations')
        .whereIn('user_id', ids)
        .whereNull('accepted_at')
        .where('expires_at', '>', this.db.fn.now())
        .select('user_id'))
        invited.add(Number(row.user_id))
    const units = await this.db('user_org_units as m')
      .join('org_units as o', 'o.id', 'm.org_unit_id')
      .whereIn('m.user_id', ids)
      .select('m.user_id', 'o.id', 'o.name', 'o.path')
      .orderBy('o.path')
    return rows.map((row) => ({
      id: row.id as number,
      fullName: (row.full_name as string | null) ?? null,
      avatarUrl: avatarUrlFor(row.id, row.avatar_version),
      email: (row.email as string | null) ?? '',
      disabledAt: row.disabled_at ? new Date(row.disabled_at as string).toISOString() : null,
      signIn: row.disabled_at
        ? 'disabled'
        : canSignIn(row)
          ? 'enabled'
          : invited.has(row.id as number)
            ? 'invited'
            : 'none',
      roles: roles
        .filter((role) => role.user_id === row.id)
        .map((role) => ({
          id: role.id,
          roleId: role.role_id,
          role: role.role,
          orgUnitId: role.org_unit_id ?? null,
          orgUnit: role.org_unit ?? null,
        })),
      orgUnits: units
        .filter((unit) => unit.user_id === row.id)
        .map((unit) => ({ id: unit.id, name: unit.name, path: String(unit.path) })),
    }))
  }
}
