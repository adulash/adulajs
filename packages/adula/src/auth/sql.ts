import type { Knex } from 'knex'
import type { AdulaAbility, Actor } from './ability.js'
import { abilitySchemas } from './ability.js'
import {
  actorConditionField,
  predicates,
  relationPath,
  relationTarget,
  resolveActorConditions,
  usesActor,
  usesRoleUnit,
  type Conditions,
  type Predicate,
  type ResourceLookup,
} from './conditions.js'
import type { Resource } from '../resource/types.js'
import { columnName, identifier } from '../resource/define_resource.js'
import {
  canonicalDate,
  canonicalDecimal,
  canonicalMoney,
  decimalShape,
} from '../resource/values.js'

export type Sql = { text: string; bindings: Knex.RawBinding[] }

const STANDARD = ['id', 'orgUnitId', 'createdBy', 'updatedBy', 'docStatus', 'version']

/**
 * The SQL of role-rule conditions on `resource` (alias `r`). A relation condition
 * (`{ 'plan.user': 5 }`, one belongsTo level) becomes an EXISTS over the live target record
 * (`deleted_at IS NULL`), so it matches only while that record exists; `lookup` resolves
 * the target. Without it, or for any other path, the conditions are refused (fail closed).
 */
export function conditionSql(
  conditions: Conditions | undefined,
  resource: Pick<Resource, 'name' | 'fields' | 'scoped' | 'submittable' | 'version'> | Resource,
  lookup?: ResourceLookup
): Sql {
  const allowed = new Set([...Object.keys(resource.fields), ...STANDARD, 'orgPath'])
  const parts = predicates(conditions, allowed)
  // The current user is bound as an integer; an unresolved placeholder must not reach SQL.
  if (usesActor(conditions))
    throw new Error('Rule conditions use $actor.id; resolve them with resolveActorConditions')
  if (usesRoleUnit(conditions))
    throw new Error('Rule conditions use $role.unit; resolve them with resolveRoleUnitConditions')
  const bindings: Knex.RawBinding[] = []
  const text = parts
    .map((predicate) => {
      if (!relationPath(predicate.field)) {
        const column =
          predicate.field === 'orgPath'
            ? 'ou.path'
            : `r.${resource.fields[predicate.field]?.column ?? columnName(predicate.field)}`
        return predicateSql(resource, predicate.field, predicate, column, bindings)
      }
      if (!lookup) throw new Error(`Relation conditions are not supported here: ${predicate.field}`)
      const { relation, key, target } = relationTarget(resource, predicate.field, lookup)
      const foreignKey = resource.fields[relation].column ?? columnName(relation)
      // Bound in text order: the target table, then the outer foreign key, then the predicate.
      const local: Knex.RawBinding[] = [
        `${identifier(target.name)} as adula_related`,
        `r.${foreignKey}`,
      ]
      const clause = predicateSql(
        target,
        key,
        predicate,
        `adula_related.${target.fields[key]?.column ?? columnName(key)}`,
        local,
        predicate.field
      )
      bindings.push(...local)
      return `EXISTS (SELECT 1 FROM ?? WHERE adula_related.id = ?? AND adula_related.deleted_at IS NULL AND ${clause})`
    })
    .join(' AND ')
  return { text: text || 'TRUE', bindings }
}

/** One predicate on `column`, typed by `key` of `owner`; pushes its bindings in text order. */
function predicateSql(
  owner: Pick<Resource, 'fields'>,
  key: string,
  { operator, value }: Predicate,
  column: string,
  bindings: Knex.RawBinding[],
  label = key
): string {
  const field = owner.fields[key]
  if (['hasMany', 'manyToMany', 'multiSelect'].includes(field?.type ?? ''))
    throw new Error('Conditions on collections are unsupported')
  const type = field?.type
  if (type === 'json' || type === 'attachment')
    throw new Error(`Conditions on ${type} fields require a typed adapter`)
  const expected =
    STANDARD.includes(key) && !field
      ? 'number'
      : type === 'integer' || type === 'belongsTo' || type === 'user' || type === 'orgUnit'
        ? 'number'
        : type === 'boolean'
          ? 'boolean'
          : 'string'
  for (const operand of Array.isArray(value) ? value : [value]) {
    const operandType = typeof operand
    if (operand !== null && operandType !== expected)
      throw new Error(`Condition type mismatch for ${label}: expected ${expected}`)
    if (typeof operand === 'number' && !Number.isSafeInteger(operand))
      throw new Error('Integer conditions require safe integers')
    if (type === 'money' && operand !== null && !canonicalMoney(operand))
      throw new Error('Money conditions require canonical integer strings')
    if ((type === 'decimal' || type === 'percent') && operand !== null) {
      const { precision, scale } = decimalShape(field as never)
      let canonical: string | undefined
      try {
        canonical = canonicalDecimal(operand, precision, scale)
      } catch {}
      // The stored form ("12.50"), so in-memory equality agrees with PostgreSQL.
      if (canonical !== operand)
        throw new Error(
          `Decimal conditions require canonical decimal strings with ${scale} decimals`
        )
    }
    if ((type === 'date' || type === 'datetime') && operand !== null) {
      if (!canonicalDate(operand, type))
        throw new Error('Date conditions require a valid ISO date or canonical UTC timestamp')
      if (operator === '$like') throw new Error('LIKE is supported on text fields only')
    }
  }
  if (operator === '$in') {
    const values = value as (string | number | boolean | null)[]
    if (!values.length) return 'FALSE'
    bindings.push(column, ...values.filter((v) => v !== null))
    const nonNull = values.filter((v) => v !== null)
    let clause = nonNull.length
      ? `COALESCE(?? IN (${nonNull.map(() => '?').join(',')}), FALSE)`
      : '?? IS NULL'
    if (nonNull.length && values.includes(null)) {
      bindings.push(column)
      clause = `(${clause} OR ?? IS NULL)`
    }
    return clause
  }
  bindings.push(column)
  if (operator === '$eq' || operator === '$ne') {
    bindings.push(value as Knex.RawBinding)
    return operator === '$eq' ? '?? IS NOT DISTINCT FROM ?' : '?? IS DISTINCT FROM ?'
  }
  bindings.push(value as Knex.RawBinding)
  if (operator === '$like') return "COALESCE(CAST(?? AS text) LIKE ? ESCAPE '', FALSE)"
  const collation = ['string', 'text', 'lookup'].includes(type ?? '') ? ' COLLATE "C"' : ''
  return `COALESCE(??${collation} ${operator === '$lt' ? '<' : '>'} ?, FALSE)`
}

/**
 * The SQL of a belongsTo field's `choices.where` on its target (alias `r`), with
 * `'$actor.id'` resolved on the target's user, createdBy and updatedBy fields.
 */
export function choiceSql(where: Conditions, target: Resource, actorId: number): Sql {
  return conditionSql(
    resolveActorConditions(where, actorId, (field) => actorConditionField(target, field)),
    target
  )
}

export function authorizationSql(
  ability: AdulaAbility,
  action: string,
  resource: Resource,
  field?: string
): Sql {
  // CASL rulesFor returns highest-priority rules first. CASE preserves last-rule-wins.
  const rules = ability
    .rulesFor(action, resource.name, field)
    .filter((rule) => !(field === undefined && rule.inverted && rule.fields))
  const bindings: Knex.RawBinding[] = []
  const schemas = abilitySchemas.get(ability)
  // Relation conditions read their targets from the schemas the ability was built with, the
  // same definitions the CASL matcher types its comparisons by.
  const lookup: ResourceLookup = (name) => schemas?.find((schema) => schema.name === name)
  const branches = rules.map((rule) => {
    for (const predicate of predicates(rule.conditions)) {
      if (
        ['money', 'decimal', 'percent'].includes(resource.fields[predicate.field]?.type ?? '') &&
        ['$lt', '$gt'].includes(predicate.operator) &&
        !abilitySchemas
          .get(ability)
          ?.some(
            (schema) =>
              schema.name === resource.name &&
              schema.fields[predicate.field]?.type === resource.fields[predicate.field]?.type
          )
      )
        throw new Error(
          'Ordered money and decimal rules require buildAbility(rules, resourceSchemas)'
        )
    }
    const where = conditionSql(rule.conditions, resource, lookup)
    bindings.push(...where.bindings)
    return `WHEN (${where.text}) THEN ${rule.inverted ? 'FALSE' : 'TRUE'}`
  })
  return {
    text: branches.length ? `(CASE ${branches.join(' ')} ELSE FALSE END)` : 'FALSE',
    bindings,
  }
}

export function accessibleBy(
  query: Knex.QueryBuilder,
  ability: AdulaAbility,
  actor: Actor,
  action: string,
  resource: Resource
) {
  const sql = authorizationSql(ability, action, resource)
  query.whereRaw(sql.text, sql.bindings)
  if (resource.scoped) {
    query.join('org_units as ou', 'ou.id', 'r.org_unit_id')
    query.where((scope) => {
      if (!actor.orgPaths.length) scope.whereRaw('FALSE')
      for (const path of actor.orgPaths) scope.orWhereRaw('ou.path <@ ?::ltree', [path])
    })
  }
  return query
}
