import { Ability, subject, fieldPatternMatcher } from '@casl/ability'
import type { Conditions } from './conditions.js'
import {
  conditionsMatcher,
  predicates,
  relationPath,
  relationTarget,
  usesActor,
  usesRoleUnit,
  type ResourceLookup,
} from './conditions.js'
import type { RecordData, Resource } from '../resource/types.js'

export type Rule = {
  subject: string
  action: string | string[]
  conditions?: Conditions
  fields?: string[]
  inverted?: boolean
}
export type Actor = {
  id: number
  orgPaths: string[]
  permissionLevel: number
  rules: Rule[]
  /** Set while an administrator acts as this user; recorded with every mutation. */
  impersonatorId?: number
}
export type AdulaAbility = Ability<[string, any], Conditions>
export const abilitySchemas = new WeakMap<
  AdulaAbility,
  readonly Pick<Resource, 'name' | 'fields'>[]
>()

export function buildAbility(
  rules: readonly Rule[],
  schemas: readonly Pick<Resource, 'name' | 'fields'>[] = []
): AdulaAbility {
  for (const rule of rules) {
    predicates(rule.conditions)
    // An unresolved placeholder would compare as text: `$ne` and inverted rules would fail open.
    if (usesActor(rule.conditions))
      throw new Error('Rule conditions use $actor.id; resolve them with resolveActorConditions')
    // The role's unit is resolved per assignment by ActorStore; unresolved it means nothing.
    if (usesRoleUnit(rule.conditions))
      throw new Error('Rule conditions use $role.unit; resolve them with resolveRoleUnitConditions')
    if (rule.fields?.length === 0) throw new Error('An empty fields rule is invalid')
    // A missing or deleted link matches no relation condition, so a denial on one would
    // lift itself; only allow rules may cross a relation (ADR 059).
    if (rule.inverted && Object.keys(rule.conditions ?? {}).some((field) => relationPath(field)))
      throw new Error('Inverted rules cannot use relation conditions')
    // A stored path whose target field was later removed or changed would read null in CASL
    // while SQL refuses it: with the definitions known, every path is checked now.
    if (schemas.length) assertRelationPaths(rule, schemas)
  }
  const ability: AdulaAbility = new Ability(
    [...rules.filter((r) => !r.inverted), ...rules.filter((r) => r.inverted)],
    {
      conditionsMatcher: (conditions) => conditionsMatcher(conditions, schemas),
      fieldMatcher: fieldPatternMatcher,
    }
  )
  abilitySchemas.set(ability, schemas)
  return ability
}

/** Every relation path of a rule names a conditionable field of a registered target. */
function assertRelationPaths(rule: Rule, schemas: readonly Pick<Resource, 'name' | 'fields'>[]) {
  const lookup: ResourceLookup = (name) => schemas.find((schema) => schema.name === name)
  for (const field of Object.keys(rule.conditions ?? {})) {
    if (!relationPath(field)) continue
    const owner = lookup(rule.subject)
    if (!owner) throw new Error(`Relation condition ${field} needs a registered resource subject`)
    const { target, key } = relationTarget(owner, field, lookup)
    const type = target.fields[key]?.type
    if (['hasMany', 'manyToMany', 'multiSelect', 'json', 'attachment'].includes(type ?? ''))
      throw new Error(`Relation condition ${field}: ${type} fields do not accept conditions`)
  }
}

export function inOrgScope(path: unknown, paths: readonly string[]) {
  return (
    typeof path === 'string' &&
    paths.some((parent) => path === parent || path.startsWith(`${parent}.`))
  )
}
export function canRecord(
  ability: AdulaAbility,
  actor: Actor,
  resource: Resource,
  action: string,
  record: RecordData,
  field?: string
) {
  return (
    (!resource.scoped || inOrgScope(record.orgPath, actor.orgPaths)) &&
    ability.can(action, subject(resource.name, record), field)
  )
}
/**
 * The record fields the ability's conditions on the resource read. A relation condition
 * (`'plan.user'`) reads its belongsTo field (`plan`); the target value is loaded separately.
 */
export function conditionFields(ability: AdulaAbility, resource: Resource): string[] {
  return [
    ...new Set(
      ability.rules
        .filter((r) => r.subject === resource.name || r.subject === 'all')
        .flatMap((r) => Object.keys(r.conditions ?? {}))
        .map((field) => relationPath(field)?.relation ?? field)
    ),
  ]
}

/**
 * The relation conditions of the ability's rules on the resource: each belongsTo field and
 * the target fields its conditions read (`{ 'plan.user': … }` → plan: [user]).
 */
export function relationConditionFields(
  ability: AdulaAbility,
  resource: Pick<Resource, 'name'>
): Map<string, string[]> {
  const paths = new Map<string, Set<string>>()
  for (const rule of ability.rules) {
    if (rule.subject !== resource.name && rule.subject !== 'all') continue
    for (const field of Object.keys(rule.conditions ?? {})) {
      const path = relationPath(field)
      if (!path) continue
      paths.set(path.relation, (paths.get(path.relation) ?? new Set()).add(path.key))
    }
  }
  return new Map([...paths].map(([relation, keys]) => [relation, [...keys]]))
}
