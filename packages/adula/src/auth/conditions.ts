import type { Scalar, RecordData, Resource } from '../resource/types.js'
import { columnName } from '../resource/define_resource.js'

/** Looks up a registered resource by name (the target of a belongsTo field). */
export type ResourceLookup = (
  name: string
) =>
  | (Pick<Resource, 'name' | 'fields'> &
      Partial<Pick<Resource, 'scoped' | 'submittable' | 'version'>>)
  | undefined

/**
 * The related records a relation condition (`'plan.user'`) reads, keyed by the belongsTo
 * field. `id` is the foreign key the entry was loaded for and `row` the live target record
 * (null when it is missing or soft-deleted). A symbol, so the entry never reaches
 * serialization, persistence or change diffs; object spreads keep it, and a stale entry
 * (the foreign key changed since) makes the check throw instead of answering.
 */
export const RELATED = Symbol('adula.related')
export type RelatedEntry = { resource: string; id: number; row: RecordData | null }
export type RelatedRecords = Record<string, RelatedEntry>

/**
 * Splits a relation condition key (`'plan.user'`) into its belongsTo field and the target
 * field; undefined for an own field. More than one level is refused.
 */
export function relationPath(field: string): { relation: string; key: string } | undefined {
  if (!field.includes('.')) return undefined
  const parts = field.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1])
    throw new Error(`Relation conditions cross one belongsTo level only: ${field}`)
  columnName(parts[0])
  columnName(parts[1])
  return { relation: parts[0], key: parts[1] }
}

/**
 * The target resource and field of a relation condition on `resource`, after checking that
 * the path is one belongsTo level to a registered resource and names a field that accepts
 * conditions there. Throws a message naming the path otherwise (fail closed).
 */
export function relationTarget(
  resource: Pick<Resource, 'name' | 'fields'>,
  field: string,
  lookup: ResourceLookup | undefined
) {
  const path = relationPath(field)
  if (!path) throw new Error(`Not a relation condition: ${field}`)
  const relation = Object.hasOwn(resource.fields, path.relation)
    ? resource.fields[path.relation]
    : undefined
  if (relation?.type !== 'belongsTo')
    throw new Error(
      `Relation condition ${field}: ${path.relation} is not a belongsTo field of ${resource.name}`
    )
  const target = lookup?.(relation.resource)
  if (!target)
    throw new Error(
      `Relation condition ${field}: the resource ${relation.resource} is not registered`
    )
  if (path.key === 'orgPath')
    throw new Error(`Relation condition ${field}: orgPath is reserved for role scope`)
  const standard: Record<string, boolean | undefined> = {
    id: true,
    createdBy: true,
    updatedBy: true,
    orgUnitId: target.scoped,
    docStatus: target.submittable,
    version: Boolean(target.version),
  }
  if (!Object.hasOwn(target.fields, path.key) && !Object.hasOwn(standard, path.key))
    throw new Error(`Unknown condition field: ${field}`)
  if (!Object.hasOwn(target.fields, path.key) && !standard[path.key])
    throw new Error(`Unknown condition field: ${field}`)
  return { ...path, target }
}

export type Operator = '$eq' | '$ne' | '$in' | '$lt' | '$gt' | '$like'
export type Conditions = Record<string, Scalar | Partial<Record<Operator, Scalar | Scalar[]>>>
export type Predicate = { field: string; operator: Operator; value: Scalar | Scalar[] }
/**
 * Role rule operand replaced by the signed-in user's id when the actor is loaded
 * (for example `{ createdBy: '$actor.id' }`). It is bound as a query parameter.
 */
export const ACTOR_ID = '$actor.id'

/**
 * Replaces ACTOR_ID operands with the actor's id; other values are returned unchanged.
 * With `accepts`, only the fields it accepts are resolved: a placeholder left on another
 * field makes buildAbility refuse the rule instead of comparing an id with text.
 */
export function resolveActorConditions(
  conditions: Conditions | undefined,
  actorId: number,
  accepts?: (field: string) => boolean
): Conditions | undefined {
  if (!conditions || typeof conditions !== 'object' || Array.isArray(conditions)) return conditions
  const resolve = (value: unknown): unknown =>
    value === ACTOR_ID ? actorId : Array.isArray(value) ? value.map(resolve) : value
  return Object.fromEntries(
    Object.entries(conditions).map(([field, condition]) => [
      field,
      accepts && !accepts(field)
        ? condition
        : condition !== null && typeof condition === 'object' && !Array.isArray(condition)
          ? Object.fromEntries(
              Object.entries(condition).map(([operator, value]) => [operator, resolve(value)])
            )
          : resolve(condition),
    ])
  ) as Conditions
}

/**
 * Fields whose conditions may name the current user: user fields, createdBy and updatedBy,
 * on the resource or, through `lookup`, on the target of a belongsTo (`'plan.user'`).
 */
export function actorConditionField(
  resource: Pick<Resource, 'name' | 'fields'> | undefined,
  field: string,
  lookup?: ResourceLookup
): boolean {
  if (resource === undefined) return false
  if (field.includes('.')) {
    try {
      const { target, key } = relationTarget(resource, field, lookup)
      return actorConditionField(target, key)
    } catch {
      return false
    }
  }
  return field === 'createdBy' || field === 'updatedBy' || resource.fields[field]?.type === 'user'
}

/**
 * Role rule operand naming the organization unit the role is assigned at, with its
 * descendants: `{ unit: '$role.unit' }` on a resource with an `orgUnit` field `unit`, or
 * `{ 'parent.unit': '$role.unit' }` across its belongsTo `parent`, lets one role assigned at
 * many units act in each on the records of that unit only. It is accepted only on `orgUnit`
 * fields (own or across one belongsTo level), alone (`'$role.unit'` or `{ $eq: '$role.unit' }`).
 * `ActorStore` replaces it per assignment with `{ $in: [unit ids] }`; a deployment-wide
 * assignment names no unit, so its rule is dropped (fail closed). ADR 064.
 */
export const ROLE_UNIT = '$role.unit'

/** Whether a condition object uses the ROLE_UNIT placeholder anywhere. */
export function usesRoleUnit(conditions: Conditions | undefined | null): boolean {
  const found = (value: unknown): boolean =>
    value === ROLE_UNIT ||
    (Array.isArray(value)
      ? value.some(found)
      : value !== null && typeof value === 'object' && Object.values(value).some(found))
  return found(conditions ?? {})
}

/**
 * Fields whose conditions may name the role's unit: `orgUnit` fields of the resource or,
 * through `lookup`, of the target of a belongsTo (`'parent.unit'`).
 */
export function roleUnitConditionField(
  resource: Pick<Resource, 'name' | 'fields'> | undefined,
  field: string,
  lookup?: ResourceLookup
): boolean {
  if (resource === undefined) return false
  if (field.includes('.')) {
    try {
      const { target, key } = relationTarget(resource, field, lookup)
      return roleUnitConditionField(target, key)
    } catch {
      return false
    }
  }
  return Object.hasOwn(resource.fields, field) && resource.fields[field]?.type === 'orgUnit'
}

/**
 * Checks every use of ROLE_UNIT in `conditions` and returns a message for the first misuse:
 * a field that is not an `orgUnit` field, or a form other than the bare placeholder or
 * `{ $eq: placeholder }`. Undefined when the conditions are valid or do not use it.
 */
export function roleUnitMisuse(
  resource: Pick<Resource, 'name' | 'fields'> | undefined,
  conditions: Conditions | undefined | null,
  lookup?: ResourceLookup
): string | undefined {
  for (const [field, condition] of Object.entries(conditions ?? {})) {
    if (!usesRoleUnit({ [field]: condition } as Conditions)) continue
    if (!roleUnitConditionField(resource, field, lookup))
      return `${ROLE_UNIT} needs an orgUnit field: ${field}`
    const bare =
      condition === ROLE_UNIT ||
      (condition !== null &&
        typeof condition === 'object' &&
        !Array.isArray(condition) &&
        Object.keys(condition).length === 1 &&
        (condition as Record<string, unknown>).$eq === ROLE_UNIT)
    if (!bare) return `${ROLE_UNIT} is used alone, without other operators: ${field}`
  }
  return undefined
}

/**
 * Replaces each ROLE_UNIT condition with `{ $in: unitIds }`, the assignment's unit and its
 * descendants. Call only after roleUnitMisuse accepted the conditions.
 */
export function resolveRoleUnitConditions(
  conditions: Conditions | undefined,
  unitIds: readonly number[]
): Conditions | undefined {
  if (!conditions || !usesRoleUnit(conditions)) return conditions
  return Object.fromEntries(
    Object.entries(conditions).map(([field, condition]) => [
      field,
      usesRoleUnit({ [field]: condition } as Conditions) ? { $in: [...unitIds] } : condition,
    ])
  ) as Conditions
}

/** Whether a condition object uses the ACTOR_ID placeholder as an operand. */
export function usesActor(conditions: Conditions | undefined | null): boolean {
  const found = (value: unknown): boolean =>
    value === ACTOR_ID ||
    (Array.isArray(value)
      ? value.some(found)
      : value !== null && typeof value === 'object' && Object.values(value).some(found))
  return found(conditions ?? {})
}
const operators = new Set(['$eq', '$ne', '$in', '$lt', '$gt', '$like'])
const scalar = (v: unknown): v is Scalar =>
  v === null ||
  ['string', 'boolean'].includes(typeof v) ||
  (typeof v === 'number' && Number.isFinite(v))

export function predicates(conditions: Conditions = {}, fields?: Set<string>): Predicate[] {
  if (!conditions || Array.isArray(conditions) || typeof conditions !== 'object')
    throw new Error('Conditions must be an object')
  return Object.entries(conditions).flatMap(([field, condition]) => {
    // A relation path is checked against the definitions by conditionSql and relationTarget.
    if (!relationPath(field)) {
      columnName(field)
      if (fields && !fields.has(field)) throw new Error(`Unknown condition field: ${field}`)
    }
    const ops = scalar(condition) ? { $eq: condition } : condition
    if (!ops || Array.isArray(ops) || typeof ops !== 'object' || !Object.keys(ops).length)
      throw new Error(`Invalid condition: ${field}`)
    return Object.entries(ops).map(([operator, value]) => {
      if (!operators.has(operator)) throw new Error(`Unsupported condition operator: ${operator}`)
      if (operator === '$in' ? !Array.isArray(value) || !value.every(scalar) : !scalar(value))
        throw new Error(`Invalid operand: ${operator}`)
      if (operator === '$like' && typeof value !== 'string')
        throw new Error('$like requires a string')
      if (['$lt', '$gt'].includes(operator) && !['string', 'number'].includes(typeof value))
        throw new Error(`${operator} requires a number or string`)
      return { field, operator: operator as Operator, value: value as Scalar | Scalar[] }
    })
  })
}

// SQL LIKE semantics: % and _ are wildcards, backslash is a literal character.
export function likePattern(value: string) {
  return new RegExp(
    `^${[...value].map((c) => (c === '%' ? '[\\s\\S]*' : c === '_' ? '[\\s\\S]' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`,
    'u'
  )
}

/**
 * Compares two decimal strings by value (-1, 0, 1), or undefined when either is not a
 * plain decimal string. Fractions are aligned, so '12.5' equals '12.50'.
 */
export function decimalCompare(left: unknown, right: unknown): -1 | 0 | 1 | undefined {
  const pattern = /^(-?)(\d+)(?:\.(\d+))?$/
  const a = typeof left === 'string' ? pattern.exec(left) : null
  const b = typeof right === 'string' ? pattern.exec(right) : null
  if (!a || !b) return undefined
  const digits = Math.max(a[3]?.length ?? 0, b[3]?.length ?? 0)
  const scaled = (match: RegExpExecArray) =>
    BigInt(`${match[1]}${match[2]}${(match[3] ?? '').padEnd(digits, '0')}`)
  const x = scaled(a)
  const y = scaled(b)
  return x < y ? -1 : x > y ? 1 : 0
}

// This matcher is used exclusively by CASL. SQL compilation shares the validated AST.
export function conditionsMatcher(
  conditions: Conditions,
  schemas: readonly Pick<Resource, 'name' | 'fields'>[] = []
) {
  const parts = predicates(conditions)
  return (record: RecordData) =>
    parts.every(({ field, operator, value }) => {
      let own = record[field] ?? null
      let ownType = schemas.find((schema) => schema.name === record.__caslSubjectType__)?.fields[
        field
      ]?.type
      const path = relationPath(field)
      if (path) {
        // Like SQL's EXISTS: without a live related record no predicate matches.
        const key = record[path.relation]
        if (key === null || key === undefined) return false
        const entry = (record as { [RELATED]?: RelatedRecords })[RELATED]?.[path.relation]
        // An unloaded or stale related record must never be answered (fail closed).
        if (!entry || entry.id !== Number(key))
          throw new Error(
            `Relation condition ${field} needs the related record: load it with loadRelated`
          )
        if (!entry.row) return false
        own = entry.row[path.key] ?? null
        ownType = schemas.find((schema) => schema.name === entry.resource)?.fields[path.key]?.type
      }
      const actual = own
      const type = ownType
      const compare = () => {
        // Decimals compare by value like PostgreSQL numeric, never as text ('9.5' < '10').
        if (type === 'decimal' || type === 'percent') return decimalCompare(actual, value)
        if (type === 'money') {
          if (
            typeof actual !== 'string' ||
            typeof value !== 'string' ||
            !/^(0|-?[1-9]\d*)$/.test(actual) ||
            !/^(0|-?[1-9]\d*)$/.test(value)
          )
            return undefined
          const left = BigInt(actual)
          const right = BigInt(value)
          return left < right ? -1 : left > right ? 1 : 0
        }
        if (typeof actual !== typeof value || actual === null) return undefined
        if (typeof actual === 'string' && typeof value === 'string') {
          const left = [...actual].map((point) => point.codePointAt(0)!)
          const right = [...value].map((point) => point.codePointAt(0)!)
          for (let index = 0; index < Math.min(left.length, right.length); index++)
            if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1
          return Math.sign(left.length - right.length)
        }
        return (actual as number) < (value as number)
          ? -1
          : (actual as number) > (value as number)
            ? 1
            : 0
      }
      const decimal = type === 'decimal' || type === 'percent'
      const same = (operand: unknown) =>
        decimal && actual !== null && operand !== null
          ? decimalCompare(actual, operand) === 0
          : actual === operand
      switch (operator) {
        case '$eq':
          return same(value)
        case '$ne':
          return !same(value)
        case '$in':
          return (value as Scalar[]).some(same)
        case '$lt':
          return compare() === -1
        case '$gt':
          return compare() === 1
        case '$like':
          return typeof actual === 'string' && likePattern(value as string).test(actual)
      }
    })
}
