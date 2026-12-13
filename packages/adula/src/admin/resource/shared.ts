import { fieldPatternMatcher, subject } from '@casl/ability'
import type { Knex } from 'knex'
import type { ResourceRegistry } from '../../resource/registry.js'
import type { Action, RecordData, Resource } from '../../resource/types.js'
import { columnName, joinTable } from '../../resource/define_resource.js'
import {
  abilitySchemas,
  buildAbility,
  canRecord,
  inOrgScope,
  relationConditionFields,
  type Actor,
  type AdulaAbility,
} from '../../auth/ability.js'
import { RELATED, type RelatedRecords } from '../../auth/conditions.js'
import { conditionSql } from '../../auth/sql.js'
import { fromRow, selectedFields } from '../contracts.js'
import { AdulaError, forbiddenAction, notFound } from '../errors.js'
import { fieldValue, isMultipleAttachment } from '../../resource/values.js'
import {
  isAttachmentId,
  loadAttachments,
  type AttachmentPreviewOptions,
} from '../../attachments/attachment_service.js'
import type { RecordPermissions } from '../presentation.js'

/**
 * What every resource operation needs: the database and the registered resources, plus
 * the deployment's attachment preview settings for the summaries readers receive.
 */
export type ResourceContext = {
  db: Knex
  registry: ResourceRegistry
  attachments?: AttachmentPreviewOptions
  /**
   * The IANA time zone (default UTC) of sequence `{YYYY}` years (#136) and of 'today'
   * defaults and date limits (#115).
   */
  timeZone?: string
  /** Receives refused links (#234); defaults to console.warn. */
  report?: (refusal: ReferenceRefusal) => void
}

/**
 * A link the writer may not view (#234). The writer receives the uniform 422 of a missing
 * link; this record tells the administrator which rule is missing. It carries no record
 * values.
 */
export type ReferenceRefusal = {
  event: 'reference.refused'
  /** The resource being written. */
  resource: string
  /** The link field. */
  field: string
  /** The linked resource. */
  target: string
  /** The permission the writer lacks on the linked record. */
  action: 'view'
  /** `no-rule`: no role rule grants viewing the target; `conditions`: a rule exists, its conditions exclude the record. */
  reason: 'no-rule' | 'conditions'
  actorId: number
}

/** Reports a refused link to the configured reporter, or console.warn (#234). */
export function reportRefusedReference(
  ctx: ResourceContext,
  ability: AdulaAbility,
  actor: Actor,
  resource: Resource,
  field: string,
  target: Resource
) {
  const refusal: ReferenceRefusal = {
    event: 'reference.refused',
    resource: resource.name,
    field,
    target: target.name,
    action: 'view',
    reason: ability.can('view', target.name) ? 'conditions' : 'no-rule',
    actorId: actor.id,
  }
  if (ctx.report) ctx.report(refusal)
  else
    console.warn(
      `adula: ${refusal.resource}.${refusal.field} refused for user ${refusal.actorId}: ` +
        `no ${refusal.action} permission on ${refusal.target} (${refusal.reason})`
    )
}

/** The clock of function and 'today' defaults and relative date limits: now, in the system zone. */
export function clockOf(ctx: ResourceContext) {
  return { timeZone: ctx.timeZone ?? 'UTC', now: new Date() }
}

/**
 * The permission level an actor needs to see or write a field: its own permissionLevel,
 * and at least 1 when the resource lists it as hidden.
 */
export function fieldLevel(resource: Resource, key: string) {
  return Math.max(resource.fields[key].permissionLevel ?? 0, resource.hidden?.includes(key) ? 1 : 0)
}

/**
 * Whether a viewer may read a field of a record: exposed by the resource (serialize, or
 * list and show), at the field's permission level, and allowed by the role rules on this
 * record. The per-field change history and the activity entries apply this rule.
 */
export function readableField(
  resource: Resource,
  record: RecordData,
  ability: AdulaAbility,
  actor: Actor,
  key: string
) {
  const serialized = resource.serialize ?? [...resource.list, ...resource.show]
  return (
    key in resource.fields &&
    serialized.includes(key) &&
    actor.permissionLevel >= fieldLevel(resource, key) &&
    ability.can('view', subject(resource.name, record), key)
  )
}

/**
 * Whether an actor may sort, filter or search by a field. Querying reveals values
 * indirectly, so it needs unconditional view access at the field's level.
 */
export function canQueryField(
  resource: Resource,
  actor: Actor,
  ability: AdulaAbility,
  key: string
) {
  const level = fieldLevel(resource, key)
  // Conditional field rules cannot safely authorize a global sort/search.
  return (
    actor.permissionLevel >= level &&
    ability.can('view', resource.name, key) &&
    !ability.rules.some(
      (rule) =>
        rule.conditions &&
        // The ability's own matcher: `salary*` or `*` covers `salary` as it does for reads (#244).
        (!rule.fields || fieldPatternMatcher([rule.fields].flat())(key)) &&
        (rule.subject === resource.name || rule.subject === 'all')
    )
  )
}

/** The actor's ability, after checking the resource offers the action and the actor holds it. */
export function authorizeAction(
  ctx: ResourceContext,
  resource: Resource,
  actor: Actor,
  action: Action
) {
  const ability = buildAbility(actor.rules, ctx.registry.all())
  if (!resource.actions.includes(action) || !ability.can(action, resource.name))
    throw forbiddenAction()
  // Refuses an unsupported rule before any record is read, relation conditions included.
  for (const rule of ability.rulesFor(action, resource.name))
    conditionSql(rule.conditions, resource, (target) =>
      ctx.registry.has(target) ? ctx.registry.get(target) : undefined
    )
  return ability
}

/** Live rows of a resource inside the actor's organization scope. */
export function scopedQuery(db: Knex, resource: Resource, actor: Actor) {
  const query = db(`${resource.name} as r`).whereNull('r.deleted_at')
  if (resource.scoped) {
    query.join('org_units as ou', 'ou.id', 'r.org_unit_id').where((scope) => {
      if (!actor.orgPaths.length) scope.whereRaw('FALSE')
      actor.orgPaths.forEach((path) => scope.orWhereRaw('ou.path <@ ?::ltree', [path]))
    })
  }
  return query
}

/** The qualified columns the ability may read (or write). */
export function columns(
  resource: Resource,
  ability: AdulaAbility,
  write = false,
  extra: string[] = []
) {
  return selectedFields(resource, ability, { write, extra }).map(
    (key) => `r.${resource.fields[key]?.column ?? columnName(key)}`
  )
}

/**
 * One live record within the actor's scope; 404 otherwise. `lock` true locks it for update
 * (and reads every writable column); 'share' locks it against a concurrent update or soft
 * delete while a write links to it (#133).
 */
export async function find(
  db: Knex,
  resource: Resource,
  actor: Actor,
  ability: AdulaAbility,
  id: number,
  lock: boolean | 'share' = false
) {
  const query = scopedQuery(db, resource, actor)
    .where('r.id', id)
    .select(columns(resource, ability, lock === true))
  if (resource.scoped) query.select('ou.path as org_path')
  if (lock === true) query.forUpdate('r')
  else if (lock === 'share') query.forShare('r')
  const row = await query.first()
  if (!row) throw notFound()
  const [record] = await withLinks(db, resource, [fromRow(row, resource)])
  await loadRelated(db, resource, [record], ability)
  return record
}

/**
 * Loads the related records that the ability's relation conditions (`'plan.user'`) read,
 * for records of the resource, so CASL answers them like the SQL EXISTS: from the live
 * (not soft-deleted) target record of each belongsTo value. One query per relation; a
 * no-op when no rule on the resource crosses a relation. Call it again after a record's
 * belongsTo value changes: a stale entry makes the CASL check throw rather than answer.
 * Mutates and returns the records.
 */
export async function loadRelated(
  db: Knex,
  resource: Resource,
  records: RecordData[],
  ability: AdulaAbility
) {
  const relations = relationConditionFields(ability, resource)
  if (!relations.size || !records.length) return records
  const schemas = abilitySchemas.get(ability) ?? []
  for (const [relation, keys] of relations) {
    const field = resource.fields[relation]
    const target =
      field?.type === 'belongsTo'
        ? schemas.find((schema) => schema.name === field.resource)
        : undefined
    if (!target || field?.type !== 'belongsTo')
      throw new Error(`Relation condition on ${resource.name}.${relation} cannot be resolved`)
    const ids = [
      ...new Set(
        records
          .map((record) => record[relation])
          .filter((value) => value !== null && value !== undefined)
          .map(Number)
      ),
    ].filter((id) => Number.isSafeInteger(id))
    const rows: RecordData[] = ids.length
      ? await db(target.name)
          .whereIn('id', ids)
          .whereNull('deleted_at')
          .select(
            [...new Set(['id', ...keys])].map(
              (key) => target.fields[key]?.column ?? columnName(key)
            )
          )
      : []
    const live = new Map(
      rows.map((row) => {
        const value = fromRow(row, target as Resource)
        return [Number(value.id), value]
      })
    )
    for (const record of records) {
      const value = record[relation]
      if (value === null || value === undefined) continue
      const holder = record as { [RELATED]?: RelatedRecords }
      // A copy: records spread from another share its entries, which must not change.
      holder[RELATED] = {
        ...holder[RELATED],
        [relation]: {
          resource: target.name,
          id: Number(value),
          row: live.get(Number(value)) ?? null,
        },
      }
    }
  }
  return records
}

/**
 * Adds the linked ids of every manyToMany field (ascending arrays) to records read
 * from the resource's table, so policies, serialization and audits see them like
 * column values. Mutates and returns the records.
 *
 * Only live targets are linked: a soft-deleted target's id is never shown, and because
 * writes diff against these ids too, its join row survives an edit and the link returns
 * when the target is restored.
 */
export async function withLinks(db: Knex, resource: Resource, records: RecordData[]) {
  if (!records.length) return records
  for (const [key, field] of Object.entries(resource.fields)) {
    if (field.type !== 'manyToMany') continue
    const join = joinTable(resource.name, key, field)
    const rows: RecordData[] = await db(join.table)
      .join(`${field.resource} as t`, 't.id', `${join.table}.${join.target}`)
      .whereNull('t.deleted_at')
      .whereIn(
        `${join.table}.${join.owner}`,
        records.map((record) => Number(record.id))
      )
      .orderBy(`${join.table}.${join.target}`)
      .select(`${join.table}.${join.owner} as owner`, `${join.table}.${join.target} as target`)
    const links = new Map<number, number[]>()
    for (const row of rows) {
      const list = links.get(Number(row.owner)) ?? []
      list.push(Number(row.target))
      links.set(Number(row.owner), list)
    }
    for (const record of records) record[key] = links.get(Number(record.id)) ?? []
  }
  return records
}

/**
 * Applies a filter on a field without a plain column comparison: a multiSelect contains
 * the value, a manyToMany links the id. Returns false for other fields.
 */
export function collectionFilter(
  query: Knex.QueryBuilder,
  resource: Resource,
  key: string,
  value: unknown
) {
  const field = resource.fields[key]
  if (field?.type === 'multiSelect') {
    const column = `r.${field.column ?? columnName(key)}`
    if (value === null)
      query.where((q) => q.whereNull(column).orWhereRaw("?? = '[]'::jsonb", [column]))
    else query.whereRaw('?? @> ?::jsonb', [column, JSON.stringify([value])])
    return true
  }
  if (field?.type === 'manyToMany') {
    const join = joinTable(resource.name, key, field)
    const links = (exists: Knex.QueryBuilder) => {
      // Links to soft-deleted targets are not shown (withLinks), so they never match.
      exists
        .from(join.table)
        .join(`${field.resource} as t`, 't.id', `${join.table}.${join.target}`)
        .whereNull('t.deleted_at')
        .whereRaw('?? = r.id', [`${join.table}.${join.owner}`])
      if (value !== null) exists.where(`${join.table}.${join.target}`, value as number)
    }
    if (value === null) query.whereNotExists(links)
    else query.whereExists(links)
    return true
  }
  return false
}

/** A live record regardless of any actor's scope, for system writes; `lock` as for find. */
export async function findAny(
  db: Knex,
  resource: Resource,
  id: number,
  lock: boolean | 'share' = false
) {
  const query = db(`${resource.name} as r`).whereNull('r.deleted_at').where('r.id', id)
  query.select(
    selectedFields(resource, buildAbility([], []), { write: true }).map(
      (key) => `r.${resource.fields[key]?.column ?? columnName(key)}`
    )
  )
  if (resource.scoped)
    query.leftJoin('org_units as ou', 'ou.id', 'r.org_unit_id').select('ou.path as org_path')
  if (lock === true) query.forUpdate('r')
  else if (lock === 'share') query.forShare('r')
  const row = await query.first()
  if (!row) throw notFound()
  const [record] = await withLinks(db, resource, [fromRow(row, resource)])
  return record
}

/** Scope (404) and conditional rules (403) of one loaded record. */
export function requireRecord(
  ability: AdulaAbility,
  actor: Actor,
  resource: Resource,
  action: Action,
  record: RecordData
) {
  if (resource.scoped && !inOrgScope(record.orgPath, actor.orgPaths)) throw notFound()
  if (!canRecord(ability, actor, resource, action, record)) throw forbiddenAction()
}

/** Which of the resource's actions the actor may take on one record now. */
export function permissions(
  resource: Resource,
  record: RecordData,
  actor: Actor,
  ability: AdulaAbility
): RecordPermissions {
  return Object.fromEntries(
    resource.actions.map((action) => [
      action,
      canRecord(ability, actor, resource, action, record) &&
        (!resource.submittable ||
          !['update', 'delete', 'submit'].includes(action) ||
          record.docStatus === 0) &&
        (action !== 'cancel' || (resource.submittable && record.docStatus === 1)) &&
        (action !== 'amend' || (resource.submittable && record.docStatus === 2)),
    ])
  )
}

/** Coerces every present field value to its stored representation (422 E_FIELD_VALUE). */
export function normalizeValues(resource: Resource, record: RecordData) {
  for (const [key, field] of Object.entries(resource.fields)) {
    if (!(key in record)) continue
    try {
      record[key] = fieldValue(field, record[key])
    } catch (error) {
      throw new AdulaError(422, 'E_FIELD_VALUE', `${key}: ${(error as Error).message}`)
    }
  }
}

/** Stored attachment ids become summaries for readers; copies keep policy checks on raw rows. */
export async function hydrate(
  db: Knex,
  resource: Resource,
  records: RecordData[],
  options: AttachmentPreviewOptions = {}
) {
  const keys = Object.keys(resource.fields).filter(
    (key) => resource.fields[key].type === 'attachment'
  )
  if (!keys.length || !records.length) return records
  // A multiple field holds an ordered array of ids: its summaries keep that order.
  const ids = records.flatMap((record) =>
    keys.flatMap((key) => (Array.isArray(record[key]) ? record[key] : [record[key]]))
  )
  const summaries = await loadAttachments(db, ids.filter(isAttachmentId), options)
  return records.map((record) => {
    const copy = { ...record }
    for (const key of keys) {
      if (!(key in copy)) continue
      const value = copy[key]
      if (isMultipleAttachment(resource.fields[key]))
        copy[key] = (Array.isArray(value) ? value : [])
          .map((id) => (isAttachmentId(id) ? summaries.get(id) : undefined))
          .filter((summary) => summary !== undefined)
      else copy[key] = isAttachmentId(value) ? (summaries.get(value) ?? null) : null
    }
    return copy
  })
}

export async function hydrateOne(
  db: Knex,
  resource: Resource,
  record: RecordData,
  options: AttachmentPreviewOptions = {}
) {
  const [hydrated] = await hydrate(db, resource, [record], options)
  return hydrated
}

/**
 * Active users eligible for a user field: members of the unit at `path` or of one of
 * its ancestors, or (without a path) users sharing organization scope with the actor.
 * A system write on an unscoped resource passes no actor: any active member qualifies.
 */
export function eligibleUsers(db: Knex, path: string | null, actor: Actor | null) {
  return db('users as u')
    .whereNull('u.disabled_at')
    .whereExists((members) => {
      members
        .from('user_org_units as m')
        .join('org_units as o', 'o.id', 'm.org_unit_id')
        .whereRaw('m.user_id = u.id')
      if (path !== null) members.whereRaw('?::ltree <@ o.path', [path])
      else if (actor)
        members.where((scope) => {
          if (!actor.orgPaths.length) scope.whereRaw('FALSE')
          for (const own of actor.orgPaths)
            scope.orWhereRaw('o.path <@ ?::ltree', [own]).orWhereRaw('o.path @> ?::ltree', [own])
        })
    })
    .distinct()
}
