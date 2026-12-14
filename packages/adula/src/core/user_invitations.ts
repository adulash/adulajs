import { createHash, randomBytes } from 'node:crypto'
import { subject } from '@casl/ability'
import type { Knex } from 'knex'
import { ActorStore } from '../auth/actor_store.js'
import { buildAbility } from '../auth/ability.js'
import { ResourceRegistry } from '../resource/registry.js'
import { AdulaError } from '../admin/errors.js'
import { logActivity } from './activity.js'
import { canSignIn, signInEnabledSql } from './sign_in.js'

const RESOURCE = 'core.users'
const INVITATIONS = 'core.user_invitations'
const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const invalid = () =>
  new AdulaError(
    422,
    'E_INVITATION_INVALID',
    'الدعوة غير صالحة أو انتهت صلاحيتها. اطلب دعوة جديدة من المسؤول.'
  )
export type InvitationDelivery = { email: string; fullName: string; token: string }

/** Pending invitations are not accounts. Password hashing and mail transport belong to the host. */
export class UserInvitations {
  constructor(private db: Knex) {}

  async canInvite(actorId: number): Promise<boolean> {
    const user = await this.db('users')
      .where('id', actorId)
      .first('disabled_at', this.db.raw(`${signInEnabledSql('users')} as sign_in_enabled`))
    if (!canSignIn(user)) return false
    const actor = await new ActorStore(this.db, new ResourceRegistry()).load(actorId)
    return buildAbility(actor.rules).can('invite', subject(RESOURCE, {}))
  }

  /**
   * Invites a new account, or with `userId` an existing person without sign-in (ADR 058 §4):
   * the e-mail defaults to the person's stored one and the name is theirs. Accepting such an
   * invitation activates that person's sign-in instead of creating a user.
   */
  async invite(
    actorId: number,
    input: { email?: string | null; fullName?: string; userId?: number | null },
    send: (invitation: InvitationDelivery) => Promise<void>,
    /** The administrator impersonating actorId; recorded in each activity entry. */
    context: { impersonatorId?: number | null } = {}
  ) {
    const impersonatorId = context.impersonatorId ?? null
    const userId = input.userId === undefined || input.userId === null ? null : Number(input.userId)
    if (userId !== null && (!Number.isSafeInteger(userId) || userId < 1))
      throw new AdulaError(422, 'E_INVITATION_INPUT', 'الشخص غير صالح')
    const person = userId === null ? null : await this.person(this.db, userId)
    const typed = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    const email = typed || (person?.email ? String(person.email).toLowerCase() : '')
    const fullName = person
      ? String(person.full_name ?? '').trim() || email
      : typeof input.fullName === 'string'
        ? input.fullName.trim()
        : ''
    if (
      !email ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !fullName ||
      fullName.length > 120
    )
      throw new AdulaError(422, 'E_INVITATION_INPUT', 'أدخل اسمًا وبريدًا إلكترونيًا صحيحين')
    const token = randomBytes(32).toString('base64url')
    const tokenHash = digest(token)
    const id = await this.db.transaction(async (trx) => {
      // Serialize resends and acceptance for the same normalized email.
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [email])
      if (!(await new UserInvitations(trx).canInvite(actorId)))
        throw new AdulaError(403, 'E_FORBIDDEN', 'ليس لديك صلاحية دعوة المستخدمين')
      if (userId !== null) {
        // Activation sets the credentials of an existing person, who may hold any role, so it
        // takes user administration (`manage` on core.users), not the invite grant alone.
        const actor = await new ActorStore(trx, new ResourceRegistry()).load(actorId)
        if (!buildAbility(actor.rules).can('manage', subject(RESOURCE, {})))
          throw new AdulaError(403, 'E_FORBIDDEN', 'تفعيل دخول شخص يحتاج صلاحية إدارة المستخدمين')
        // Only a person who is active and has no sign-in yet is activated this way.
        const current = await this.person(trx, userId, true)
        if (current.disabled_at)
          throw new AdulaError(409, 'E_PERSON_DISABLED', 'الشخص معطّل؛ فعّله أولًا ثم ادعه')
        if (canSignIn(current))
          throw new AdulaError(409, 'E_SIGN_IN_ACTIVE', 'دخول هذا الشخص مفعّل بالفعل')
      }
      if (
        await trx('users')
          .whereRaw('lower(email) = ?', [email])
          .where((query) => {
            if (userId !== null) query.whereNot('id', userId)
          })
          .first('id')
      )
        throw new AdulaError(409, 'E_USER_EXISTS', 'يوجد حساب بهذا البريد بالفعل')
      // One pending invitation per person: a new address replaces the previous one.
      if (userId !== null)
        await trx('user_invitations')
          .where('user_id', userId)
          .whereNot('email', email)
          .whereNull('accepted_at')
          .delete()
      const previous = await trx('user_invitations').where({ email }).first()
      // A live invitation for this address that names someone else is never replaced silently.
      if (
        previous &&
        !previous.accepted_at &&
        new Date(previous.expires_at).getTime() > Date.now() &&
        (previous.user_id ?? null) !== userId
      )
        throw new AdulaError(
          409,
          'E_INVITATION_OTHER',
          'هذا البريد في دعوة معلّقة لشخص آخر؛ انتظر انتهاءها أو استخدم بريدًا آخر'
        )
      if (previous && Date.now() - new Date(previous.created_at).getTime() < 60_000)
        throw new AdulaError(429, 'E_INVITATION_WAIT', 'انتظر دقيقة قبل إعادة إرسال الدعوة')
      const [row] = await trx('user_invitations')
        .insert({
          email,
          full_name: fullName,
          user_id: userId,
          invited_by: actorId,
          token_hash: tokenHash,
          expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
          accepted_at: null,
          created_at: trx.fn.now(),
        })
        .onConflict('email')
        .merge()
        .returning('id')
      await logActivity(trx, {
        resource: INVITATIONS,
        recordId: row.id,
        actorId,
        impersonatorId,
        action: 'invitation_created',
        changes: userId === null ? { email } : { email, userId },
      })
      return row.id as number
    })
    try {
      await send({ email, fullName, token })
    } catch {
      // Revoke only this attempt; a newer resend must survive an older transport failure.
      await this.db('user_invitations')
        .where({ id, token_hash: tokenHash })
        .whereNull('accepted_at')
        .delete()
      await logActivity(this.db, {
        resource: INVITATIONS,
        recordId: id,
        actorId,
        impersonatorId,
        action: 'invitation_delivery_failed',
        changes: { email },
      })
      throw new AdulaError(
        503,
        'E_INVITATION_DELIVERY',
        'تعذر إرسال الدعوة. تحقق من إعدادات البريد ثم أعد المحاولة.'
      )
    }
    await logActivity(this.db, {
      resource: INVITATIONS,
      recordId: id,
      actorId,
      impersonatorId,
      action: 'invitation_sent',
      changes: { email },
    })
    return { id, email }
  }

  /** The person an invitation names, or 404. */
  private async person(db: Knex, id: number, lock = false) {
    const query = db('users')
      .where('id', id)
      .first(
        'id',
        'email',
        'full_name',
        'disabled_at',
        db.raw(`${signInEnabledSql('users')} as sign_in_enabled`)
      )
    if (lock) query.forUpdate()
    const row = await query
    if (!row) throw new AdulaError(404, 'E_USER_NOT_FOUND', 'المستخدم غير موجود')
    return row
  }

  async valid(token: string) {
    if (!/^[\w-]{43}$/.test(token)) return false
    return Boolean(
      await this.db('user_invitations')
        .where('token_hash', digest(token))
        .whereNull('accepted_at')
        .where('expires_at', '>', this.db.fn.now())
        .first('id')
    )
  }

  async accept(
    token: string,
    password: string,
    hashPassword: (password: string) => Promise<string>
  ) {
    if (!(await this.valid(token))) throw invalid()
    if (typeof password !== 'string' || password.length < 8 || password.length > 64)
      throw new AdulaError(422, 'E_PASSWORD', 'كلمة المرور من 8 إلى 64 حرفًا')
    const passwordHash = await hashPassword(password)
    return this.db.transaction(async (trx) => {
      const pending = await trx('user_invitations').where('token_hash', digest(token)).first()
      if (!pending) throw invalid()
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [pending.email])
      const row = await trx('user_invitations')
        .where({ id: pending.id, token_hash: digest(token) })
        .whereNull('accepted_at')
        .where('expires_at', '>', trx.fn.now())
        .forUpdate()
        .first()
      if (!row) throw invalid()
      if (row.user_id !== null && row.user_id !== undefined) {
        // Activates the named person (ADR 058 §4): still active, still without sign-in, and
        // no other user took the address meanwhile; otherwise the token is invalid.
        const person = await trx('users')
          .where('id', row.user_id)
          .forUpdate()
          .first('id', 'disabled_at', trx.raw(`${signInEnabledSql('users')} as sign_in_enabled`))
        if (
          !person ||
          person.disabled_at ||
          canSignIn(person) ||
          (await trx('users')
            .whereRaw('lower(email) = ?', [row.email])
            .whereNot('id', row.user_id)
            .first('id'))
        )
          throw invalid()
        await trx('users').where('id', row.user_id).update({
          email: row.email,
          password: passwordHash,
          sign_in_enabled: true,
          updated_at: trx.fn.now(),
        })
        await trx('user_invitations').where('id', row.id).update({ accepted_at: trx.fn.now() })
        await logActivity(trx, {
          resource: RESOURCE,
          recordId: row.user_id,
          actorId: row.user_id,
          action: 'sign_in_activated',
          changes: { invitedBy: row.invited_by },
        })
        return { id: Number(row.user_id) }
      }
      if (await trx('users').whereRaw('lower(email) = ?', [row.email]).first('id')) throw invalid()
      const [user] = await trx('users')
        .insert({
          email: row.email,
          full_name: row.full_name,
          password: passwordHash,
          created_at: trx.fn.now(),
          updated_at: trx.fn.now(),
        })
        .returning('id')
      await trx('user_invitations').where('id', row.id).update({ accepted_at: trx.fn.now() })
      // No role or organizational membership can be supplied by either HTTP request.
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: user.id,
        actorId: user.id,
        action: 'invitation_accepted',
        changes: { invitedBy: row.invited_by },
      })
      return { id: user.id as number }
    })
  }
}
