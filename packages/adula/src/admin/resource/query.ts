import type { Knex } from 'knex'
import type {
  Field,
  JsonValue,
  RecordData,
  Resource,
  SerializedRecord,
} from '../../resource/types.js'
import { columnName } from '../../resource/define_resource.js'
import { accessibleBy, authorizationSql, choiceSql, conditionSql } from '../../auth/sql.js'
import { canRecord, type Actor, type AdulaAbility } from '../../auth/ability.js'
import type { RecordPermissions } from '../presentation.js'
import { fromRow, jsonValue, serialize } from '../contracts.js'
import { resolveActorConditions, type Conditions } from '../../auth/conditions.js'
import {
  AdulaError,
  assertFeature,
  forbiddenField,
  invalidCursor,
  invalidFilter,
  notFound,
  searchUnavailable,
} from '../errors.js'
import { fieldValue, isMultipleAttachment } from '../../resource/values.js'
import {
  authorizeAction,
  canQueryField,
  columns,
  fieldLevel,
  hydrate,
  permissions,
  type ResourceContext,
  collectionFilter,
  withLinks,
  loadRelated,
} from './shared.js'
import { access, preload, titler, withRelatedColumns } from './read.js'
import { tagKey } from '../../collaboration/tag_key.js'

/** Per-process cache of planner row estimates for identical list queries. */
const estimates = new Map<string, { rows: number; at: number }>()
const ESTIMATE_TTL_MS = 30_000
const ESTIMATE_CACHE_LIMIT = 500

export type AggregateOptions = {
  /** Up to three queryable fields (docStatus and orgUnitId are also accepted). */
  groupBy?: string[]
  /** Count rows per group (default true). */
  count?: boolean
  /** Integer, money, decimal or percent fields to total per group; totals are decimal strings. */
  sum?: string[]
  /** Equality filters, as in list(). */
  filters?: Record<string, unknown>
  /** Role-rule style conditions ($eq, $ne, $in, $lt, $gt, $like, "$actor.id"). */
  where?: Conditions
  search?: string
}
export type AggregateRow = {
  group: Record<string, JsonValue>
  count?: number
  sum?: Record<string, string | null>
}
const AGGREGATE_GROUP_LIMIT = 1000

/**
 * The default order's key: the creation time, newest first. Not a field, so a request cannot
 * name it; a cursor carries it.
 */
const NEWEST = '_created'
/** The column alias of the creation time's exact text in a list query. */
const NEWEST_VALUE = '_created_at'

export type ListOptions = {
  limit?: number
  cursor?: string
  search?: string
  sort?: string
  direction?: 'asc' | 'desc'
  filters?: Record<string, unknown>
  /** Only records carrying this tag (see RecordCollaboration.setTags). */
  tag?: string
  estimate?: boolean
  /**
   * Only soft-deleted records («المحذوفات»), for actors who may delete records of the
   * resource (403 otherwise). Rows are those the actor's delete rules reach, and each
   * row's permissions carry `restore` (ADR 046).
   */
  trashed?: boolean
  /**
   * Only these records, under the same authorization as the whole list: the row a dialog just
   * created, pinned at the top of the list it was created from.
   */
  ids?: number[]
  /**
   * Only the records linking to one record through a belongsTo field that declares
   * `related` (ADR 060): «عرض الكل» of a related section, `?related[field]=id`. The linked
   * record must be one the actor may view; a hidden and a missing one are the same 404. The
   * value only narrows the list: every rule, relation condition and scope still applies.
   */
  related?: { field: string; id: number }
}

/** A `related` list option after authorization: the column and the parent id. */
type RelatedScope = { column: string; field: string; id: number }

/**
 * Checks a `related` list option: a belongsTo field of the resource that declares `related`
 * and that the actor may read, and a linked record the actor may view. A hidden record and
 * a missing one both answer 404 with the same body, so the option reveals nothing about
 * records the actor cannot see.
 */
/**
 * Whether a conditional field rule decides, record by record, if the actor may read `field`.
 * Such a link cannot back a related filter: the count, the export limit and the page cursor
 * would reveal links the list hides (ADR 060).
 */
export function linkVariesByRecord(ability: AdulaAbility, resource: Resource, field: string) {
  // rulesFor applies the ability's own field matcher, so `*` patterns count too.
  return ability
    .rulesFor('view', resource.name, field)
    .some((rule) => rule.conditions !== undefined && rule.fields !== undefined)
}

async function relatedScope(
  ctx: ResourceContext,
  resource: Resource,
  actor: Actor,
  related: ListOptions['related']
): Promise<RelatedScope | undefined> {
  if (related === undefined || related === null) return undefined
  const field = typeof related === 'object' ? related.field : undefined
  const id = typeof related === 'object' ? Number(related.id) : Number.NaN
  const definition =
    typeof field === 'string' && Object.hasOwn(resource.fields, field)
      ? resource.fields[field]
      : undefined
  if (definition?.type !== 'belongsTo' || !definition.related)
    throw invalidFilter('Unsupported related filter')
  const ability = authorizeAction(ctx, resource, actor, 'view')
  if (
    actor.permissionLevel < fieldLevel(resource, field!) ||
    !ability.can('view', resource.name, field!) ||
    linkVariesByRecord(ability, resource, field!)
  )
    throw forbiddenField(`Field cannot be filtered: ${field}`)
  if (!Number.isSafeInteger(id) || id <= 0) throw notFound()
  try {
    await access(ctx, definition.resource, id, actor, 'view', ctx.db)
  } catch (error) {
    // Hidden (scope, rules, no view at all) and missing are one answer (#234).
    if (error instanceof AdulaError && [403, 404].includes(error.status)) throw notFound()
    throw error
  }
  return { column: `r.${definition.column ?? columnName(field!)}`, field: field!, id }
}

/**
 * Coerces a query-string or API filter/cursor value to the field's stored representation,
 * so a mismatch is rejected before PostgreSQL raises an invalid-input error.
 */
function queryValue(field: Field, value: unknown): unknown {
  if (value === null) return null
  let candidate: unknown = value
  switch (field.type) {
    case 'integer':
    case 'belongsTo':
    case 'user':
    case 'orgUnit':
    case 'attachment':
      if (typeof value === 'string' && /^-?\d{1,10}$/.test(value)) candidate = Number(value)
      break
    // A multiSelect filter is one option it contains; a manyToMany filter one linked id.
    case 'multiSelect':
      return (
        fieldValue({ ...field, min: undefined, max: undefined }, [String(value)]) as string[]
      )[0]
    case 'manyToMany':
      return (
        fieldValue(field, [
          typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : value,
        ]) as number[]
      )[0]
    case 'decimal':
    case 'percent':
    case 'enum':
    case 'email':
    case 'phone':
    case 'url':
      if (typeof value === 'number') candidate = String(value)
      break
    case 'boolean':
      if (value === 'true') candidate = true
      else if (value === 'false') candidate = false
      break
    case 'string':
    case 'text':
    case 'lookup':
      if (typeof value === 'number' || typeof value === 'boolean') candidate = String(value)
      break
    case 'money':
    case 'date':
    case 'datetime':
      break
    default:
      throw new Error('Field cannot be compared')
  }
  // Length, pattern and range limits describe stored values, not the probes compared with them.
  return fieldValue(
    { ...field, min: undefined, max: undefined, pattern: undefined } as Field,
    candidate
  )
}

/** A scalar filter operand: equality, or one value of an operator. */
export type ListFilterScalar = string | number | boolean | null
/**
 * A list or aggregate filter value (ADR 046): a scalar (equality, null = IS NULL) or one
 * operator object. `in` takes 1–50 values (an array or a comma-separated string);
 * `gte`/`lte` are an inclusive range and may be combined; `empty` matches NULL (and the
 * empty string on text fields) when true and the opposite when false.
 */
export type ListFilterValue =
  | ListFilterScalar
  | { in: ListFilterScalar[] | string }
  | { gte?: ListFilterScalar; lte?: ListFilterScalar }
  | { empty: boolean | 'true' | 'false' }

/** Most values an `in` filter accepts. */
export const FILTER_IN_LIMIT = 50
const IN_TYPES = new Set([
  'string',
  'text',
  'email',
  'phone',
  'url',
  'enum',
  'lookup',
  'integer',
  'belongsTo',
  'user',
  'orgUnit',
])
const RANGE_TYPES = new Set(['integer', 'money', 'decimal', 'percent', 'date', 'datetime'])
const TEXT_TYPES = new Set(['string', 'text', 'email', 'phone', 'url', 'enum', 'lookup'])
const COLLECTION_TYPES = new Set(['multiSelect', 'manyToMany'])

/** A typed filter condition, after validation and coercion of every operand. */
export type FilterCondition =
  | { kind: 'eq'; value: unknown }
  | { kind: 'in'; values: unknown[] }
  | { kind: 'range'; gte?: unknown; lte?: unknown }
  | { kind: 'empty'; empty: boolean }

function isScalar(value: unknown) {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value)
}

/** Query strings parse long `in[]` lists as objects with index keys; read them as arrays. */
function asList(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') return value.split(',').map((entry) => entry.trim())
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
    if (keys.length && keys.every((key) => /^\d{1,3}$/.test(key)))
      return keys
        .sort((a, b) => Number(a) - Number(b))
        .map((key) => (value as Record<string, unknown>)[key])
  }
  return null
}

/**
 * Validates one filter value against its field and coerces every operand to the field's
 * stored representation. Throws 422 E_FILTER for an unknown operator, an operator the
 * field type does not support, or an operand that does not fit the field.
 */
export function filterCondition(key: string, field: Field, value: unknown): FilterCondition {
  const coerce = (operand: unknown) => {
    try {
      return queryValue(field, operand)
    } catch {
      throw invalidFilter(`Invalid filter value: ${key}`)
    }
  }
  if (isScalar(value)) return { kind: 'eq', value: coerce(value) }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw invalidFilter('Invalid filter value')
  const operators = Object.keys(value)
  const entry = value as Record<string, unknown>
  if (operators.length === 1 && operators[0] === 'in') {
    if (!IN_TYPES.has(field.type)) throw invalidFilter(`Unsupported filter operator: ${key}`)
    const operands = asList(entry.in)
    if (!operands || !operands.length || operands.length > FILTER_IN_LIMIT)
      throw invalidFilter(`Invalid filter value: ${key}`)
    const values = operands.map((operand) => {
      if (operand === null || operand === '' || !isScalar(operand))
        throw invalidFilter(`Invalid filter value: ${key}`)
      return coerce(operand)
    })
    return { kind: 'in', values: [...new Set(values)] }
  }
  if (operators.length === 1 && operators[0] === 'empty') {
    const empty = entry.empty
    if (empty === true || empty === 'true') return { kind: 'empty', empty: true }
    if (empty === false || empty === 'false') return { kind: 'empty', empty: false }
    throw invalidFilter(`Invalid filter value: ${key}`)
  }
  if (operators.length && operators.every((operator) => operator === 'gte' || operator === 'lte')) {
    if (!RANGE_TYPES.has(field.type)) throw invalidFilter(`Unsupported filter operator: ${key}`)
    const bound = (operand: unknown) => {
      if (operand === null || operand === '' || !isScalar(operand))
        throw invalidFilter(`Invalid filter value: ${key}`)
      return coerce(operand)
    }
    return {
      kind: 'range',
      ...('gte' in entry ? { gte: bound(entry.gte) } : {}),
      ...('lte' in entry ? { lte: bound(entry.lte) } : {}),
    }
  }
  throw invalidFilter(`Unsupported filter operator: ${key}`)
}

/**
 * Filters shared by list() and aggregate(): each key must be a filterable field the
 * caller allows querying, and each value a scalar or operator object whose operands
 * coerce to the field's type (see ListFilterValue).
 */
function applyFilters(
  query: Knex.QueryBuilder,
  resource: Resource,
  filters: Record<string, unknown>,
  queryable: (key: string) => boolean
) {
  if (!filters || typeof filters !== 'object' || Array.isArray(filters))
    throw invalidFilter('Invalid filter value')
  for (const [key, value] of Object.entries(filters)) {
    if (
      !Object.hasOwn(resource.fields, key) ||
      !resource.fields[key]?.filterable ||
      !queryable(key)
    )
      throw invalidFilter('Unsupported filter')
    const field = resource.fields[key]
    const condition = filterCondition(key, field, value)
    const column = `r.${field.column ?? columnName(key)}`
    // multiSelect and manyToMany match one member, or none at all for an empty filter.
    if (COLLECTION_TYPES.has(field.type)) {
      if (condition.kind === 'eq') collectionFilter(query, resource, key, condition.value)
      else if (condition.kind === 'empty' && condition.empty)
        collectionFilter(query, resource, key, null)
      else if (condition.kind === 'empty')
        query.whereNot((present) => {
          collectionFilter(present, resource, key, null)
        })
      else throw invalidFilter(`Unsupported filter operator: ${key}`)
      continue
    }
    // Several files filter only by having files or none (ADR 047).
    if (isMultipleAttachment(field)) {
      if (condition.kind !== 'empty') throw invalidFilter(`Unsupported filter operator: ${key}`)
      if (condition.empty)
        query.where((empty) => {
          empty.whereNull(column).orWhereRaw(`?? = '[]'::jsonb`, [column])
        })
      else query.whereNotNull(column).whereRaw(`?? <> '[]'::jsonb`, [column])
      continue
    }
    switch (condition.kind) {
      case 'eq':
        if (condition.value === null) query.whereNull(column)
        else query.where(column, condition.value as string)
        break
      case 'in':
        query.whereIn(column, condition.values as string[])
        break
      case 'range':
        if (condition.gte !== undefined) query.where(column, '>=', condition.gte as string)
        if (condition.lte !== undefined) query.where(column, '<=', condition.lte as string)
        break
      case 'empty': {
        const text = TEXT_TYPES.has(field.type)
        if (condition.empty)
          query.where((empty) => {
            empty.whereNull(column)
            if (text) empty.orWhere(column, '')
          })
        else {
          query.whereNotNull(column)
          if (text) query.whereNot(column, '')
        }
        break
      }
    }
  }
}

/** Full-text search, allowed only when the caller may query every searchable field. */
function applySearch(
  query: Knex.QueryBuilder,
  resource: Resource,
  search: string,
  queryable: (key: string) => boolean
) {
  const searchable = Object.entries(resource.fields).filter(([, f]) => f.searchable)
  if (!searchable.length || searchable.some(([key]) => !queryable(key))) throw searchUnavailable()
  // The stored vector keeps the columns the table was created with; a field that stopped being
  // searchable (and may now be hidden) stays in it. Its GIN index narrows the rows, and the
  // same text over the definition's current searchable columns decides the match.
  const searched = searchable.map(([key, field]) => `r.${field.column ?? columnName(key)}`)
  const current = searched.map(() => "coalesce(??, '')").join(" || ' ' || ")
  query.whereRaw("r.search_vector @@ plainto_tsquery('simple', ?)", [search])
  query.whereRaw(`to_tsvector('simple', ${current}) @@ plainto_tsquery('simple', ?)`, [
    ...searched,
    search,
  ])
}

/**
 * The authorized, filtered list query of list() before keyset paging and ordering, with
 * what paging needs. Shared with countUpTo() so a count uses exactly the list's rules.
 */
function listQuery(
  ctx: ResourceContext,
  name: string,
  actor: Actor,
  options: ListOptions,
  choices?: Conditions,
  related?: RelatedScope
) {
  const resource = ctx.registry.get(name)
  // The option narrows the list only after relatedScope authorized its linked record.
  if (options.related !== undefined && related === undefined)
    throw new Error('A related list option must be authorized with relatedScope')
  const ability = authorizeAction(ctx, resource, actor, 'view')
  const trashed = options.trashed === true
  // The trash is reached through the delete permission: restore reuses the delete rule.
  if (trashed) authorizeAction(ctx, resource, actor, 'delete')
  const queryable = (key: string) => canQueryField(resource, actor, ability, key)
  const limit = Math.max(1, Math.min(100, Math.floor(Number(options.limit) || 25)))
  // The user's sort, else the resource's declared one, else newest first (owner, 2.3.0).
  const chosen = options.sort ?? resource.defaultSort?.field
  const sort = chosen ?? NEWEST
  const direction =
    options.direction === 'desc' || options.direction === 'asc'
      ? options.direction
      : options.sort
        ? 'asc'
        : chosen
          ? (resource.defaultSort?.direction ?? 'asc')
          : 'desc'
  if (sort !== 'id' && sort !== NEWEST && !resource.fields[sort]?.sortable)
    throw new AdulaError(422, 'E_SORT', 'Unsupported sort field')
  // The creation time orders the list only by default; it is not a field a request names.
  if (options.sort === NEWEST) throw new AdulaError(422, 'E_SORT', 'Unsupported sort field')
  // Sorting/filtering private fields would otherwise reveal their values indirectly.
  if (sort !== 'id' && sort !== NEWEST && !queryable(sort))
    throw forbiddenField('Forbidden sort field')
  const sortColumn =
    sort === NEWEST ? 'r.created_at' : `r.${resource.fields[sort]?.column ?? columnName(sort)}`
  const base = ctx.db(`${name} as r`)
  if (trashed) {
    base.whereNotNull('r.deleted_at')
    // Deleted rows are listed when both the view and the delete rules reach them.
    const viewable = authorizationSql(ability, 'view', resource)
    base.whereRaw(viewable.text, viewable.bindings)
  } else base.whereNull('r.deleted_at')
  if (options.ids) {
    const ids = options.ids.filter((id) => Number.isSafeInteger(id) && id > 0)
    if (ids.length === 0) base.whereRaw('false')
    else base.whereIn('r.id', ids)
  }
  if (related) base.where(related.column, related.id)
  const query = accessibleBy(base, ability, actor, trashed ? 'delete' : 'view', resource)
  // A belongsTo field's choices.where, declared in code (not request input).
  if (choices) {
    const where = choiceSql(choices, resource, actor.id)
    query.whereRaw(where.text, where.bindings)
  }
  query.select(columns(resource, ability, false, sort === NEWEST ? [] : [sort]))
  // The creation time as PostgreSQL prints it, microseconds included: a page's cursor must
  // compare exactly, which a JavaScript Date (milliseconds) would not.
  if (sort === NEWEST) query.select(ctx.db.raw('r.created_at::text as ??', [NEWEST_VALUE]))
  if (resource.scoped) query.select('ou.path as org_path')
  if (options.search) applySearch(query, resource, options.search, queryable)
  applyFilters(query, resource, options.filters ?? {}, queryable)
  if (options.tag !== undefined && options.tag !== null && options.tag !== '') {
    assertFeature(resource, 'tags')
    // Compared on the tag's key, as setTags stores it: «ادارة» finds «إدارة» (#121).
    if (typeof options.tag !== 'string' || options.tag.length > 240)
      throw invalidFilter('Invalid tag filter')
    const key = tagKey(options.tag)
    query.whereExists((exists) =>
      exists
        .from('taggables as tg')
        .join('tags as tn', 'tn.id', 'tg.tag_id')
        .where('tg.resource', name)
        .whereRaw('tg.record_id = r.id')
        .where('tn.key', key)
    )
  }
  return { resource, ability, trashed, limit, sort, direction, sortColumn, query }
}

/**
 * How many records list() would return for these options, counting at most `max` + 1,
 * so callers can refuse an oversized request with one bounded query.
 */
export async function countUpTo(
  ctx: ResourceContext,
  name: string,
  actor: Actor,
  options: ListOptions,
  max: number
): Promise<number> {
  const related = await relatedScope(ctx, ctx.registry.get(name), actor, options.related)
  const { query } = listQuery(ctx, name, actor, options, undefined, related)
  const bounded = query
    .clearSelect()
    .select('r.id')
    .limit(max + 1)
  const [row] = await ctx.db.from(bounded.as('bounded')).count<{ count: string }[]>('* as count')
  return Number(row.count)
}

/**
 * Distinct tag names on records list() would return to the actor, for tag suggestions
 * (RecordCollaboration.tagOptions): the same rules, organization scope and soft-delete
 * filter apply, so a suggestion never names a tag found only on records the actor cannot see.
 * Tags are unique by key (tagKey), so each suggestion is one spelling of one tag.
 */
export async function tagNames(
  ctx: ResourceContext,
  name: string,
  actor: Actor,
  limit: number
): Promise<string[]> {
  const { query, resource } = listQuery(ctx, name, actor, {})
  assertFeature(resource, 'tags')
  const ids = query.clearSelect().select('r.id')
  const names = await ctx
    .db('taggables as t')
    .join('tags', 'tags.id', 't.tag_id')
    .where('t.resource', name)
    .whereIn('t.record_id', ids)
    .distinct('tags.name')
    .orderBy('tags.name')
    .limit(limit)
    .pluck('tags.name')
  return names.map(String)
}

export async function list(
  ctx: ResourceContext,
  name: string,
  actor: Actor,
  options: ListOptions = {},
  /** Only targets a belongsTo field may newly choose (its `choices.where`). */
  choices?: Conditions
) {
  const related = await relatedScope(ctx, ctx.registry.get(name), actor, options.related)
  const { resource, ability, trashed, limit, sort, direction, sortColumn, query } = listQuery(
    ctx,
    name,
    actor,
    options,
    choices,
    related
  )
  // Estimate the authorized, filtered query, never the deployment-wide table cardinality.
  // Only the first page pays for the extra planner round trip; later pages keep its figure.
  let estimatedTotal: number | undefined
  // The authorized, filtered query before the cursor and the page limit narrow it.
  const counted = query.clone()
  if (options.estimate !== false && !options.cursor) {
    // A search is counted, never planned: the planner reads the stored vector's statistics,
    // which can still hold words of a field that is no longer searchable (#258).
    estimatedTotal = options.search ? 0 : await estimate(ctx.db, query)
  }
  if (options.cursor) {
    const cursor = decodeCursor(resource, options.cursor, sort, direction)
    query.where((q) => {
      if (cursor.value === null)
        q.whereNull(sortColumn).andWhere('r.id', direction === 'asc' ? '>' : '<', cursor.id)
      else
        q.where(sortColumn, direction === 'asc' ? '>' : '<', cursor.value as string)
          .orWhere((same) =>
            same
              .where(sortColumn, cursor.value as string)
              .andWhere('r.id', direction === 'asc' ? '>' : '<', cursor.id)
          )
          .orWhereNull(sortColumn)
    })
  }
  query.orderBy(sortColumn, direction, 'last')
  if (sort !== 'id') query.orderBy('r.id', direction)
  const rows = await query.limit(limit + 1)
  const records: RecordData[] = rows
    .slice(0, limit)
    .map((row: RecordData) => fromRow(row, resource))
  await withLinks(ctx.db, resource, records)
  await loadRelated(ctx.db, resource, records, ability)
  const last = records.at(-1)
  const lastRow = rows[Math.min(rows.length, limit) - 1] as Record<string, unknown> | undefined
  if (estimatedTotal !== undefined) {
    estimatedTotal =
      !options.cursor && rows.length <= limit
        ? rows.length
        : estimatedTotal < EXACT_COUNT_LIMIT
          ? await exactCount(ctx.db, counted, Math.max(estimatedTotal, rows.length))
          : Math.max(estimatedTotal, rows.length)
  }
  const hydrated = await hydrate(ctx.db, resource, records, ctx.attachments)
  const title = await titler(ctx, resource)
  const linkedRows = await preload(ctx, resource, records, actor)
  return {
    data: withRelatedColumns(
      resource,
      hydrated.map((record): SerializedRecord => {
        const row = serialize(resource, record, ability, actor)
        // Like related rows, list rows carry the title formatted from the visible values (#110).
        return { ...row, _title: title(row) }
      }),
      linkedRows
    ),
    permissions: Object.fromEntries(
      records.map((record) => [
        String(record.id),
        trashed
          ? trashedPermissions(resource, record, actor, ability)
          : permissions(resource, record, actor, ability),
      ])
    ),
    meta: {
      limit,
      estimatedTotal,
      nextCursor:
        rows.length > limit && last
          ? Buffer.from(
              JSON.stringify({
                id: last.id,
                value: sort === NEWEST ? lastRow?.[NEWEST_VALUE] : (last[sort] ?? null),
                sort,
                direction,
              })
            ).toString('base64url')
          : null,
    },
    related: linkedRows,
  }
}

/** A deleted record can only be viewed or restored; restore follows the delete rule. */
function trashedPermissions(
  resource: Resource,
  record: RecordData,
  actor: Actor,
  ability: AdulaAbility
): RecordPermissions {
  return {
    ...Object.fromEntries(resource.actions.map((action) => [action, false])),
    view: canRecord(ability, actor, resource, 'view', record),
    restore: canRecord(ability, actor, resource, 'delete', record),
  }
}

/**
 * Planner estimates are coarse for small tables and scoped filters (#111): below this figure the
 * list counts exactly, so a figure under it is the real count of the authorized, filtered rows.
 */
const EXACT_COUNT_LIMIT = 1000

/** The exact row count up to EXACT_COUNT_LIMIT; above it, an estimate known to exceed the limit. */
async function exactCount(db: Knex, query: Knex.QueryBuilder, estimated: number) {
  const bounded = query
    .clearSelect()
    .clearOrder()
    .select('r.id')
    .limit(EXACT_COUNT_LIMIT + 1)
  const [row] = await db.from(bounded.as('bounded')).count<{ count: string }[]>('* as count')
  const count = Number(row.count)
  return count > EXACT_COUNT_LIMIT ? Math.max(estimated, EXACT_COUNT_LIMIT + 1) : count
}

/** The planner's row estimate of a list query, reused briefly for the identical query. */
async function estimate(db: Knex, query: Knex.QueryBuilder) {
  const compiled = query.clone().clearSelect().select('r.id').toSQL()
  // The planner estimate is approximate by nature; reuse it briefly for the same
  // authorized, filtered query instead of planning it on every first page.
  const key = `${compiled.sql}\u0000${JSON.stringify(compiled.bindings)}`
  const cached = estimates.get(key)
  if (cached && cached.at > Date.now() - ESTIMATE_TTL_MS) return cached.rows
  const plan = await db.raw(`EXPLAIN (FORMAT JSON) ${compiled.sql}`, [...compiled.bindings])
  const rows = Number(plan.rows[0]['QUERY PLAN'][0].Plan['Plan Rows'])
  if (estimates.size >= ESTIMATE_CACHE_LIMIT) estimates.delete(estimates.keys().next().value!)
  estimates.set(key, { rows, at: Date.now() })
  return rows
}

/** A keyset cursor of list(), checked against the current sort and the sort field's type. */
function decodeCursor(resource: Resource, encoded: unknown, sort: string, direction: string) {
  let cursor: { id: number; value: unknown; sort: string; direction: string }
  try {
    if (typeof encoded !== 'string') throw new Error('Cursor must be a string')
    cursor = JSON.parse(Buffer.from(encoded, 'base64url').toString())
  } catch {
    throw invalidCursor()
  }
  if (
    !cursor ||
    typeof cursor !== 'object' ||
    Array.isArray(cursor) ||
    cursor.sort !== sort ||
    cursor.direction !== direction ||
    !Number.isSafeInteger(cursor.id) ||
    cursor.id < 1 ||
    cursor.id > 2147483647 ||
    cursor.value === undefined ||
    (cursor.value !== null && !['number', 'string', 'boolean'].includes(typeof cursor.value))
  )
    throw invalidCursor()
  // The sort key must have the sort field's type, or PostgreSQL rejects the comparison.
  try {
    if (sort === NEWEST) {
      // PostgreSQL's own text form of a timestamp with time zone, as the list printed it.
      if (
        typeof cursor.value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/.test(cursor.value)
      )
        throw new Error('Cursor time mismatch')
    } else if (sort === 'id') {
      if (cursor.value !== cursor.id) throw new Error('Cursor id mismatch')
    } else cursor.value = fieldValue(resource.fields[sort], cursor.value)
  } catch {
    throw invalidCursor()
  }
  return cursor
}

/** Counts and totals over viewable records; see ResourceService.aggregate. */
export async function aggregate(
  ctx: ResourceContext,
  name: string,
  actor: Actor,
  options: AggregateOptions = {}
): Promise<{ rows: AggregateRow[]; truncated: boolean }> {
  const resource = ctx.registry.get(name)
  const ability = authorizeAction(ctx, resource, actor, 'view')
  const standard = new Set([
    ...(resource.submittable ? ['docStatus'] : []),
    ...(resource.scoped ? ['orgUnitId'] : []),
  ])
  const column = (key: string) => `r.${resource.fields[key]?.column ?? columnName(key)}`
  const queryable = (key: unknown, kinds?: string[]) => {
    if (typeof key !== 'string') return false
    if (standard.has(key)) return !kinds
    // Own keys only: names such as "constructor" are not fields.
    if (!Object.hasOwn(resource.fields, key)) return false
    const field = resource.fields[key]
    return (
      Boolean(field) &&
      !['hasMany', 'manyToMany', 'json', 'attachment'].includes(field.type) &&
      (!kinds || kinds.includes(field.type)) &&
      canQueryField(resource, actor, ability, key)
    )
  }
  const groupBy = options.groupBy ?? []
  const sums = options.sum ?? []
  if (!Array.isArray(groupBy) || groupBy.length > 3 || !Array.isArray(sums) || sums.length > 5)
    throw new AdulaError(422, 'E_AGGREGATE', 'Group by up to three fields and total up to five')
  for (const key of groupBy)
    if (!queryable(key)) throw forbiddenField(`Field cannot be grouped: ${String(key)}`)
  for (const key of sums)
    if (!queryable(key, ['integer', 'money', 'decimal', 'percent']))
      throw forbiddenField(`Field cannot be totalled: ${String(key)}`)
  const query = accessibleBy(
    ctx.db(`${name} as r`).whereNull('r.deleted_at'),
    ability,
    actor,
    'view',
    resource
  )
  // A manyToMany field cannot be grouped or totalled, but filters by one linked id or none.
  applyFilters(
    query,
    resource,
    options.filters ?? {},
    (key) =>
      queryable(key) ||
      (Object.hasOwn(resource.fields, key) &&
        resource.fields[key].type === 'manyToMany' &&
        canQueryField(resource, actor, ability, key))
  )
  if (options.where !== undefined && options.where !== null) {
    if (typeof options.where !== 'object' || Array.isArray(options.where))
      throw invalidFilter('Conditions must be an object')
    for (const key of Object.keys(options.where))
      if (!queryable(key)) throw forbiddenField(`Field cannot be filtered: ${key}`)
    let where
    try {
      where = conditionSql(resolveActorConditions(options.where, actor.id), resource)
    } catch (error) {
      throw invalidFilter((error as Error).message)
    }
    query.whereRaw(where.text, where.bindings)
  }
  if (options.search) applySearch(query, resource, options.search, (key) => queryable(key))
  const selects: (string | Knex.Raw)[] = groupBy.map(
    (key, index) => `${key === 'docStatus' ? 'r.doc_status' : column(key)} as g${index}`
  )
  if (options.count !== false) selects.push(ctx.db.raw('count(*)::int as count'))
  sums.forEach((key, index) =>
    selects.push(ctx.db.raw(`sum(??)::text as s${index}`, [column(key)]))
  )
  query.select(selects)
  groupBy.forEach((_, index) => query.groupByRaw(`${index + 1}`))
  groupBy.forEach((_, index) => query.orderByRaw(`${index + 1} ASC NULLS LAST`))
  const rows = await query.limit(AGGREGATE_GROUP_LIMIT + 1)
  return {
    truncated: rows.length > AGGREGATE_GROUP_LIMIT,
    rows: rows.slice(0, AGGREGATE_GROUP_LIMIT).map((row: RecordData) => {
      const group = fromRow(
        Object.fromEntries(
          groupBy.map((key, index) => [
            key === 'docStatus'
              ? 'doc_status'
              : key === 'orgUnitId'
                ? 'org_unit_id'
                : (resource.fields[key].column ?? columnName(key)),
            row[`g${index}`],
          ])
        ),
        resource
      )
      return {
        group: Object.fromEntries(groupBy.map((key) => [key, jsonValue(group[key])])),
        ...(options.count !== false ? { count: Number(row.count) } : {}),
        ...(sums.length
          ? {
              sum: Object.fromEntries(
                sums.map((key, index) => [
                  key,
                  row[`s${index}`] === null ? null : String(row[`s${index}`]),
                ])
              ),
            }
          : {}),
      }
    }),
  }
}
