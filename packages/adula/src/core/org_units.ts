import { randomBytes } from 'node:crypto'
import type { Knex } from 'knex'
import type { ResourceRegistry } from '../resource/registry.js'
import { identifier } from '../resource/define_resource.js'
import { AdulaError } from '../admin/errors.js'
import { moveOrgUnit } from '../org/org_service.js'
import { logActivity } from './activity.js'
import { labelText } from '../languages/catalog.js'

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
  path: string
  depth: number
  members: number
}

const RESOURCE = 'core.org_units'
// Shared with moveOrgUnit so every tree edit serializes on the same lock.
const TREE_LOCK = 717010

function text(value: unknown, field: string) {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed || trimmed.length > 100)
    throw new AdulaError(422, 'E_ORG_INPUT', `${field} مطلوب (حتى 100 حرف)`)
  return trimmed
}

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
      path: row.path,
      depth: Number(row.depth),
      members: Number(row.members),
    }))
  }

  async create(actorId: number, input: { parentId: number | null; name: string; type: string }) {
    const name = text(input.name, 'الاسم')
    const type = this.declared(text(input.type, 'النوع'))
    return this.db.transaction(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(?)', [TREE_LOCK])
      const parent =
        input.parentId === null ? null : await trx('org_units').where('id', input.parentId).first()
      if (input.parentId !== null && !parent)
        throw new AdulaError(404, 'E_ORG_NOT_FOUND', 'الوحدة الأم غير موجودة')
      this.requireParent(type, parent ? String(parent.type) : null)
      const [unit] = await trx('org_units')
        .insert({
          parent_id: input.parentId,
          name,
          type,
          path: `tmp_${randomBytes(8).toString('hex')}`,
        })
        .returning('id')
      const path = parent ? `${parent.path}.${unit.id}` : `${unit.id}`
      await trx('org_units').where('id', unit.id).update({ path })
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: unit.id,
        actorId,
        action: 'create',
        changes: { name, type, parentId: input.parentId, path },
      })
      return { id: unit.id as number, path }
    })
  }

  async rename(actorId: number, id: number, value: string) {
    const name = text(value, 'الاسم')
    return this.db.transaction(async (trx) => {
      const unit = await this.find(trx, id)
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
      const unit = await this.find(trx, id)
      const parent = parentId === null ? null : await trx('org_units').where('id', parentId).first()
      // A move under the unit itself or its descendant is left to moveOrgUnit's cycle refusal.
      const cycle =
        parent &&
        (String(parent.path) === String(unit.path) ||
          String(parent.path).startsWith(`${String(unit.path)}.`))
      if (parent && !cycle) this.requireParent(String(unit.type), String(parent.type))
      else if (parentId === null) this.requireParent(String(unit.type), null)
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
      const unit = await this.find(trx, id)
      if (unit.type === type) return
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
      if (blockers.length)
        throw new AdulaError(
          409,
          'E_ORG_TYPE_CONFLICT',
          `لا يمكن تغيير النوع إلى ${this.label(type)}: ${blockers.join('؛ ')}`
        )
      await trx('org_units').where('id', id).update({ type })
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: id,
        actorId,
        action: 'retype',
        changes: { from: unit.type, to: type },
      })
    })
  }

  /** A unit leaves only when nothing points at it: children, memberships or scoped records. */
  async delete(actorId: number, id: number) {
    return this.db.transaction(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(?)', [TREE_LOCK])
      const unit = await this.find(trx, id)
      if (await trx('org_units').where('parent_id', id).first())
        throw new AdulaError(409, 'E_ORG_HAS_CHILDREN', 'انقل الوحدات الفرعية أولاً')
      if (
        (await trx('user_org_units').where('org_unit_id', id).first()) ||
        (await trx('user_roles').where('org_unit_id', id).first())
      )
        throw new AdulaError(409, 'E_ORG_HAS_MEMBERS', 'أزل أعضاء الوحدة وأدوارها المقيدة أولاً')
      for (const resource of this.registry.all().filter((r) => r.scoped)) {
        const record = await trx(identifier(resource.name)).where('org_unit_id', id).first('id')
        if (record)
          throw new AdulaError(
            409,
            'E_ORG_HAS_RECORDS',
            `الوحدة تحتوي سجلات في ${resource.label.ar}؛ انقلها أولاً`
          )
      }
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

  private async find(db: Knex, id: number) {
    const unit = await db('org_units').where('id', id).first()
    if (!unit) throw new AdulaError(404, 'E_ORG_NOT_FOUND', 'الوحدة التنظيمية غير موجودة')
    return unit
  }
}
