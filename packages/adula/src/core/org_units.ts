import { randomBytes } from 'node:crypto'
import type { Knex } from 'knex'
import type { ResourceRegistry } from '../resource/registry.js'
import { columnName, identifier } from '../resource/define_resource.js'
import { AdulaError } from '../admin/errors.js'
import { moveOrgUnit } from '../org/org_service.js'
import { logActivity } from './activity.js'
import { labelText } from '../languages/catalog.js'
import { ORG_UNIT_CODE_INDEX } from '../database/schema.js'
import {
  parentPath,
  structureRights,
  type StructureAction,
  type StructureRights,
} from './org_structure.js'

/** A declared unit type as the structure screen offers it (ADR 057 §1). */
export type OrgUnitTypeOption = {
  key: string
  label: string
  /** Allowed parent types, `null` for a root; omitted, any parent. */
  parents?: (string | null)[]
}

export type OrgUnitNode = {
  id: number
  parentId: number | null
  name: string
  type: string
  /** The unit code (ADR 057 §3), null without one; optional for code built before it. */
  code?: string | null
  path: string
  depth: number
  members: number
}

/**
 * A unit as the structure screen shows it to one person (ADR 057 §5): `actions` are allowed
 * on the unit itself (at its parent's position), `childActions` under it (`create` a child,
 * `move` a unit into it).
 */
export type StructureNode = OrgUnitNode & {
  actions: StructureAction[]
  childActions: StructureAction[]
  /**
   * The unit lies inside the reader's memberships. A unit outside them is never moved under
   * one inside them (owner's decision 1b), so the screen offers no such target.
   */
  inScope: boolean
}

const RESOURCE = 'core.org_units'
// Shared with moveOrgUnit so every tree edit serializes on the same lock.
const TREE_LOCK = 717010

/**
 * A unit code (ADR 057 §3): trimmed, 1–32 characters without spaces; empty means none.
 */
function unitCode(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string')
    throw new AdulaError(422, 'E_ORG_CODE', 'الرمز من 1 إلى 32 حرفًا بلا مسافات')
  const code = value.trim()
  if (!code) return null
  if (!/^\S{1,32}$/.test(code))
    throw new AdulaError(422, 'E_ORG_CODE', 'الرمز من 1 إلى 32 حرفًا بلا مسافات')
  return code
}

/** The same answer for a code taken by another unit, whatever the scope. */
const codeTaken = (code: string) =>
  new AdulaError(409, 'E_ORG_CODE_TAKEN', `الرمز «${code}» مستخدم لوحدة أخرى`)

/** A unique violation of the code index raced past the check under the tree lock. */
function codeConflict(error: unknown, code: string | null) {
  const { code: sqlState, constraint } = (error ?? {}) as { code?: string; constraint?: string }
  return sqlState === '23505' && constraint === ORG_UNIT_CODE_INDEX && code
    ? codeTaken(code)
    : error
}

function text(value: unknown, field: string) {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed || trimmed.length > 100)
    throw new AdulaError(422, 'E_ORG_INPUT', `${field} مطلوب (حتى 100 حرف)`)
  return trimmed
}

/** The structural rule's refusal (ADR 057 §5). */
const structureRefusal = () =>
  new AdulaError(
    403,
    'E_ORG_STRUCTURE',
    'تغيير الهيكل هنا لمن يملك الصلاحية في الوحدة الأعلى من الوحدة الأم أو أعلى منها'
  )

export class OrgUnitsAdmin {
  constructor(
    private db: Knex,
    private registry: ResourceRegistry
  ) {}

  /**
   * The declared unit types in the current language, or undefined when the system declares
   * none and the type is free text (ADR 057 §1).
   */
  types(): OrgUnitTypeOption[] | undefined {
    return this.registry.orgUnitTypes()?.map((type) => ({
      key: type.key,
      label: labelText(type.label),
      ...(type.parents ? { parents: [...type.parents] } : {}),
    }))
  }

  async tree(): Promise<OrgUnitNode[]> {
    const rows = await this.db('org_units as o')
      .select(
        'o.id',
        'o.parent_id',
        'o.name',
        'o.type',
        this.db.raw("to_jsonb(o) ->> 'code' AS code"),
        this.db.raw('o.path::text AS path'),
        this.db.raw('nlevel(o.path) AS depth'),
        this.db.raw('(SELECT count(*) FROM user_org_units m WHERE m.org_unit_id = o.id) AS members')
      )
      .orderBy('o.path')
    return rows.map((row) => ({
      id: row.id,
      parentId: row.parent_id ?? null,
      name: row.name,
      type: row.type,
      code: row.code ?? null,
      path: row.path,
      depth: Number(row.depth),
      members: Number(row.members),
    }))
  }

  /** A person's structural rights as they are now (ADR 057 §5). */
  rights(actorId: number): Promise<StructureRights> {
    return structureRights(this.db, actorId)
  }

  /**
   * The structure screen for one person (ADR 057 §5): `null` when they hold no structural
   * action, so the screen refuses them. Otherwise the units in their scope (`scope` paths,
   * `'all'` for a deployment-wide reader) and in the subtrees where they may act, each with
   * the actions the rule allows there, and `rootActions` for the root level.
   */
  async structure(actorId: number, scope: readonly string[] | 'all') {
    const rights = await this.rights(actorId)
    if (!rights.any()) return null
    const reach = rights.reach()
    const within = (path: string, roots: readonly string[]) =>
      roots.some((root) => path === root || path.startsWith(`${root}.`))
    const nodes = await this.tree()
    // The same memberships the move check reads under the tree lock (decision 1b).
    const memberships = await this.memberships(this.db, actorId)
    const units: StructureNode[] = nodes
      .filter(
        (node) =>
          scope === 'all' || reach === null || within(node.path, scope) || within(node.path, reach)
      )
      .map((node) => ({
        ...node,
        actions: rights.actionsAt(parentPath(node.path)),
        childActions: rights
          .actionsAt(node.path)
          .filter((action) => action === 'create' || action === 'move'),
        inScope: within(node.path, memberships),
      }))
    const rootActions = rights
      .actionsAt(null)
      .filter((action) => action === 'create' || action === 'move')
    return { units, rootActions, administrator: rights.administrator }
  }

  /**
   * The structural rule (ADR 057 §5), read fresh under the tree lock: the actor acts at every
   * position, else 403 E_ORG_STRUCTURE.
   */
  private async authorize(
    trx: Knex,
    actorId: number,
    action: StructureAction,
    ...positions: (string | null)[]
  ) {
    const rights = await structureRights(trx, actorId)
    if (positions.every((position) => rights.can(action, position))) return
    throw structureRefusal()
  }

  async create(
    actorId: number,
    input: { parentId: number | null; name: string; type: string; code?: string | null }
  ) {
    const name = text(input.name, 'الاسم')
    const type = this.declared(text(input.type, 'النوع'))
    const code = unitCode(input.code)
    return this.db.transaction(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(?)', [TREE_LOCK])
      const parent =
        input.parentId === null
          ? null
          : await this.locate(trx, actorId, input.parentId, 'الوحدة الأم غير موجودة')
      await this.authorize(trx, actorId, 'create', parent ? String(parent.path) : null)
      this.requireParent(type, parent ? String(parent.type) : null)
      await this.requireFreeCode(trx, code, type)
      const [unit] = await trx('org_units')
        .insert({
          parent_id: input.parentId,
          name,
          type,
          code,
          path: `tmp_${randomBytes(8).toString('hex')}`,
        })
        .returning('id')
        .catch((error: unknown) => {
          throw codeConflict(error, code)
        })
      const path = parent ? `${parent.path}.${unit.id}` : `${unit.id}`
      await trx('org_units').where('id', unit.id).update({ path })
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: unit.id,
        actorId,
        action: 'create',
        changes: { name, type, parentId: input.parentId, path, ...(code ? { code } : {}) },
      })
      return { id: unit.id as number, path }
    })
  }

  async rename(actorId: number, id: number, value: string) {
    const name = text(value, 'الاسم')
    return this.db.transaction(async (trx) => {
      // The tree lock, so the rule below decides on the position the unit has now.
      await trx.raw('SELECT pg_advisory_xact_lock(?)', [TREE_LOCK])
      const unit = await this.locate(trx, actorId, id)
      await this.authorize(trx, actorId, 'rename', parentPath(String(unit.path)))
      await trx('org_units').where('id', id).update({ name })
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: id,
        actorId,
        action: 'rename',
        changes: { from: unit.name, to: name },
      })
    })
  }

  async move(actorId: number, id: number, parentId: number | null) {
    return this.db.transaction(async (trx) => {
      // The same lock as moveOrgUnit (re-entrant), so a retype cannot change the types checked.
      await trx.raw('SELECT pg_advisory_xact_lock(?)', [TREE_LOCK])
      const unit = await this.locate(trx, actorId, id)
      const parent =
        parentId === null
          ? null
          : await this.locate(trx, actorId, parentId, 'الوحدة الأم غير موجودة')
      // Taking a unit out of one branch and into another needs the rule at both positions.
      await this.authorize(
        trx,
        actorId,
        'move',
        parentPath(String(unit.path)),
        parent ? String(parent.path) : null
      )
      // A move under the unit itself or its descendant is left to moveOrgUnit's cycle refusal.
      const cycle =
        parent &&
        (String(parent.path) === String(unit.path) ||
          String(parent.path).startsWith(`${String(unit.path)}.`))
      if (parent && !cycle) this.requireParent(String(unit.type), String(parent.type))
      else if (parentId === null) this.requireParent(String(unit.type), null)
      if (!cycle) await this.refuseWidening(trx, actorId, String(unit.path), parent)
      await moveOrgUnit(trx, id, parentId)
      const moved = await trx('org_units').where('id', id).first()
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: id,
        actorId,
        action: 'move',
        changes: { from: unit.parent_id ?? null, to: parentId, path: String(moved.path) },
      })
    })
  }

  /**
   * Changes a unit's type (ADR 057 §1). The new type must be declared when the system declares
   * types, allowed under the unit's parent, and allowed as the parent of each child; otherwise
   * 409 E_ORG_TYPE_CONFLICT names what blocks it. Logs `retype` with `{ from, to }`.
   */
  async retype(actorId: number, id: number, value: string) {
    const type = this.declared(text(value, 'النوع'))
    return this.db.transaction(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(?)', [TREE_LOCK])
      const unit = await this.locate(trx, actorId, id)
      await this.authorize(trx, actorId, 'retype', parentPath(String(unit.path)))
      if (unit.type === type) return
      // Waits for writes that hold the unit (FOR SHARE while storing an orgUnit value), so
      // the reference check below sees every record they committed.
      await trx('org_units').where('id', id).forUpdate().first('id')
      const blockers: string[] = []
      const parent = unit.parent_id ? await this.find(trx, unit.parent_id) : null
      if (!this.allowed(type, parent ? String(parent.type) : null))
        blockers.push(
          parent
            ? `لا تقع ${this.label(type)} تحت «${parent.name}» (${this.label(String(parent.type))})`
            : `لا تكون ${this.label(type)} جذرًا للهيكل`
        )
      const children = await trx('org_units').where('parent_id', id).orderBy('name')
      for (const child of children)
        if (!this.allowed(String(child.type), type))
          blockers.push(`الوحدة «${child.name}» (${this.label(String(child.type))}) لا تقع تحتها`)
      // A code unique per type must stay free among the units of the new type (ADR 057 §3).
      if (unit.code && this.registry.orgUnitCodeScope() === 'type') {
        const taken = await trx('org_units')
          .where('type', type)
          .whereRaw('lower(code) = lower(?)', [unit.code])
          .whereNot('id', id)
          .first('id')
        if (taken) blockers.push(`الرمز «${unit.code}» مستخدم لوحدة أخرى من النوع الجديد`)
      }
      // A unit profile limited to other types would no longer fit the unit (ADR 057 §2).
      for (const profile of this.registry.orgUnitProfiles()) {
        const types = profile.orgUnitProfile?.types
        if (!types || types.includes(type)) continue
        if (await trx(identifier(profile.name)).where('org_unit_id', id).first('id'))
          blockers.push(`للوحدة ${profile.label.ar} لا يقبل هذا النوع`)
      }
      // An orgUnit value limited to other types keeps the unit's type (ADR 057 §4).
      for (const { resource, column, field } of this.unitReferences())
        if (
          field.types &&
          !field.types.includes(type) &&
          (await trx(identifier(resource.name)).where(column, id).first('id'))
        )
          blockers.push(`حقل «${field.label.ar}» في ${resource.label.ar} لا يقبل هذا النوع`)
      if (blockers.length)
        throw new AdulaError(
          409,
          'E_ORG_TYPE_CONFLICT',
          `لا يمكن تغيير النوع إلى ${this.label(type)}: ${blockers.join('؛ ')}`
        )
      await trx('org_units')
        .where('id', id)
        .update({ type })
        .catch((error: unknown) => {
          throw codeConflict(error, unit.code ?? null)
        })
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: id,
        actorId,
        action: 'retype',
        changes: { from: unit.type, to: type },
      })
    })
  }

  /**
   * Sets or clears a unit's code (ADR 057 §3): trimmed, 1–32 characters without spaces, unique
   * case-insensitively in the declared scope (`orgUnitCode.unique`, `'system'` by default),
   * else 409 E_ORG_CODE_TAKEN. Logs `code` with `{ from, to }`.
   */
  async setCode(actorId: number, id: number, value: string | null) {
    const code = unitCode(value)
    return this.db.transaction(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(?)', [TREE_LOCK])
      const unit = await this.locate(trx, actorId, id)
      await this.authorize(trx, actorId, 'code', parentPath(String(unit.path)))
      const from = (unit.code as string | null) ?? null
      if (from === code) return
      await this.requireFreeCode(trx, code, String(unit.type), id)
      await trx('org_units')
        .where('id', id)
        .update({ code })
        .catch((error: unknown) => {
          throw codeConflict(error, code)
        })
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: id,
        actorId,
        action: 'code',
        changes: { from, to: code },
      })
    })
  }

  /** Every orgUnit field of the registry with its column. */
  private unitReferences() {
    return this.registry
      .all()
      .flatMap((resource) =>
        Object.entries(resource.fields).flatMap(([key, field]) =>
          field.type === 'orgUnit'
            ? [{ resource, field, column: identifier(field.column ?? columnName(key)) }]
            : []
        )
      )
  }

  /**
   * A unit leaves only when nothing points at it: children, memberships or scoped records,
   * unit profiles included, live or deleted, and orgUnit field values.
   */
  async delete(actorId: number, id: number) {
    return this.db.transaction(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(?)', [TREE_LOCK])
      const unit = await this.locate(trx, actorId, id)
      await this.authorize(trx, actorId, 'delete', parentPath(String(unit.path)))
      if (await trx('org_units').where('parent_id', id).first())
        throw new AdulaError(409, 'E_ORG_HAS_CHILDREN', 'انقل الوحدات الفرعية أولاً')
      if (
        (await trx('user_org_units').where('org_unit_id', id).first()) ||
        (await trx('user_roles').where('org_unit_id', id).first())
      )
        throw new AdulaError(409, 'E_ORG_HAS_MEMBERS', 'أزل أعضاء الوحدة وأدوارها المقيدة أولاً')
      // Records in the recycle bin count too, and so do unit profiles (ADR 057 §6): AdulaJS
      // never deletes another application's records with the unit. The refusal names each.
      const holding: string[] = []
      for (const resource of this.registry.all().filter((r) => r.scoped)) {
        const record = await trx(identifier(resource.name)).where('org_unit_id', id).first('id')
        if (record) holding.push(resource.label.ar)
      }
      if (holding.length)
        throw new AdulaError(
          409,
          'E_ORG_HAS_RECORDS',
          `الوحدة تحتوي سجلات في ${holding.join('، ')}؛ انقلها أولاً`
        )
      // Records of any application that name the unit in an orgUnit field, deleted ones too.
      const referring = new Set<string>()
      for (const { resource, column } of this.unitReferences())
        if (await trx(identifier(resource.name)).where(column, id).first('id'))
          referring.add(resource.label.ar)
      if (referring.size)
        throw new AdulaError(
          409,
          'E_ORG_HAS_REFERENCES',
          `سجلات تشير إلى الوحدة في ${[...referring].join('، ')}؛ غيّرها أولاً`
        )
      await trx('org_units').where('id', id).delete()
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: id,
        actorId,
        action: 'delete',
        changes: { name: unit.name, path: String(unit.path) },
      })
    })
  }

  /** 409 when another unit holds `code` in the declared scope; checked under the tree lock. */
  private async requireFreeCode(db: Knex, code: string | null, type: string, exceptId?: number) {
    if (!code) return
    const query = db('org_units').whereRaw('lower(code) = lower(?)', [code])
    if (this.registry.orgUnitCodeScope() === 'type') query.where('type', type)
    if (exceptId !== undefined) query.whereNot('id', exceptId)
    if (await query.first('id')) throw codeTaken(code)
  }

  /** The type itself when it is declared, or when the system declares none; else 422. */
  private declared(type: string) {
    const types = this.registry.orgUnitTypes()
    if (types && !types.some((declared) => declared.key === type))
      throw new AdulaError(422, 'E_ORG_TYPE', `نوع الوحدة «${type}» غير معلن`)
    return type
  }

  /**
   * Whether a unit of `type` may sit under a parent of `parentType` (`null` for a root). An
   * undeclared type, or a declared one without `parents`, may sit anywhere (ADR 057 §1).
   */
  private allowed(type: string, parentType: string | null) {
    const parents = this.registry.orgUnitTypes()?.find((declared) => declared.key === type)?.parents
    return !parents || parents.includes(parentType)
  }

  private requireParent(type: string, parentType: string | null) {
    if (!this.allowed(type, parentType))
      throw new AdulaError(
        422,
        'E_ORG_TYPE_PARENT',
        parentType === null
          ? `لا تكون ${this.label(type)} جذرًا للهيكل`
          : `لا تقع ${this.label(type)} تحت ${this.label(parentType)}`
      )
  }

  /** «وحدة من نوع <label>», the declared label or the stored key. */
  private label(type: string) {
    const declared = this.registry.orgUnitTypes()?.find((candidate) => candidate.key === type)
    return `وحدة من نوع «${declared ? labelText(declared.label) : type}»`
  }

  /**
   * A unit for a structural write. Only the administrator learns that an id is missing (404);
   * anyone else gets the rule's refusal, so a narrow grant cannot probe which units exist.
   */
  /**
   * Owner's decision 1b on ADR 057 §5 (2026-12-15): a move never widens what the mover sees.
   * Record scope follows the mover's memberships, read fresh under the tree lock; a unit
   * outside it may not land inside it, since its records would then open to the mover.
   */
  private async refuseWidening(
    trx: Knex,
    actorId: number,
    path: string,
    parent: { path: unknown } | null
  ) {
    const scope = await this.memberships(trx, actorId)
    const within = (candidate: string) =>
      scope.some((root) => candidate === root || candidate.startsWith(`${root}.`))
    const id = path.slice(path.lastIndexOf('.') + 1)
    const landing = parent ? `${String(parent.path)}.${id}` : id
    if (!within(path) && within(landing)) throw structureRefusal()
  }

  /** The paths of the units a person is a member of: their record scope. */
  private memberships(db: Knex, actorId: number): Promise<string[]> {
    return db('user_org_units as m')
      .join('org_units as o', 'o.id', 'm.org_unit_id')
      .where('m.user_id', actorId)
      .select(db.raw('o.path::text AS path'))
      .then((rows) => rows.map((row: { path: string }) => row.path))
  }

  private async locate(
    trx: Knex,
    actorId: number,
    id: number,
    message = 'الوحدة التنظيمية غير موجودة'
  ) {
    const unit = await trx('org_units').where('id', id).first()
    if (unit) return unit
    const rights = await structureRights(trx, actorId)
    if (rights.administrator) throw new AdulaError(404, 'E_ORG_NOT_FOUND', message)
    throw structureRefusal()
  }

  private async find(db: Knex, id: number) {
    const unit = await db('org_units').where('id', id).first()
    if (!unit) throw new AdulaError(404, 'E_ORG_NOT_FOUND', 'الوحدة التنظيمية غير موجودة')
    return unit
  }
}
