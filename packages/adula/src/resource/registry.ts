import type { Module, OrgUnitType, Resource } from './types.js'
import {
  RELATED_COLUMN_TYPES,
  assertLabel,
  identifier,
  joinTable,
  scopeParents,
} from './define_resource.js'
import { assertPrintTemplateColumns } from '../integrations/print_templates.js'
import { choiceSql, conditionSql } from '../auth/sql.js'
import {
  actorConditionField,
  resolveActorConditions,
  resolveRoleUnitConditions,
  roleUnitMisuse,
  usesActor,
  usesRoleUnit,
  type Conditions,
} from '../auth/conditions.js'
import { yearlySequence } from '../services/settings.js'

export class ResourceRegistry {
  #resources = new Map<string, Resource>()
  #owners = new Map<string, string>()
  #modules = new Map<string, Module>()

  register(modules: readonly Module[]) {
    const next = new ResourceRegistry()
    for (const module of modules) {
      identifier(module.name)
      if (next.#modules.has(module.name)) throw new Error(`Duplicate module: ${module.name}`)
      for (const dep of module.dependsOn)
        if (!next.#modules.has(dep))
          throw new Error(`Module ${module.name} must follow dependency ${dep}`)
      next.#modules.set(module.name, module)
      for (const resource of module.resources) {
        if (next.#resources.has(resource.name))
          throw new Error(`Duplicate resource: ${resource.name}`)
        next.#resources.set(resource.name, resource)
        next.#owners.set(resource.name, module.name)
      }
    }
    const lookupKeys = new Set<string>()
    const roleKeys = new Set<string>()
    for (const module of next.#modules.values()) {
      for (const [group, rows] of Object.entries(module.lookups ?? {})) {
        identifier(group)
        for (const row of rows) {
          if (typeof row.key !== 'string' || !row.key.trim() || row.key.length > 255)
            throw new Error(`Module ${module.name}: invalid lookup key in ${group}`)
          assertLabel(row.label, `Module ${module.name}: lookup ${group}.${row.key}`)
          if (lookupKeys.has(`${group}\u0000${row.key}`))
            throw new Error(`Duplicate lookup: ${group}.${row.key}`)
          lookupKeys.add(`${group}\u0000${row.key}`)
        }
      }
      for (const role of module.defaultRoles ?? []) {
        if (!/^[a-z][a-z0-9_]{0,99}$/.test(role.key))
          throw new Error(`Module ${module.name}: invalid role key ${role.key}`)
        if (roleKeys.has(role.key)) throw new Error(`Duplicate default role: ${role.key}`)
        if (!role.name?.trim())
          throw new Error(`Module ${module.name}: role ${role.key} needs a name`)
        roleKeys.add(role.key)
      }
      assertModulePages(next, module)
    }
    for (const module of next.#modules.values()) assertModuleLinks(next, module)
    assertOrgUnitTypes([...next.#modules.values()])
    assertOrgUnitProfiles(next)
    assertOrgUnitFields(next)
    // Fields sharing a sequence key share its counter, so they must issue the same pattern.
    const formats = new Map<string, { format: string | undefined; where: string }>()
    for (const resource of next.all())
      for (const [key, field] of Object.entries(resource.fields)) {
        if (!field.sequence) continue
        const seen = formats.get(field.sequence)
        if (seen && seen.format !== field.sequenceFormat)
          throw new Error(
            `${resource.name}.${key}: sequence ${field.sequence} has another sequenceFormat in ${seen.where}`
          )
        formats.set(field.sequence, {
          format: field.sequenceFormat,
          where: `${resource.name}.${key}`,
        })
      }
    // A yearly sequence counts in rows `<key>.<year>`; no other key may look like one.
    for (const [key, { where }] of formats) {
      const owner = /^(.*)\.\d{4}$/.exec(key)?.[1]
      if (owner !== undefined && yearlySequence(formats.get(owner)?.format))
        throw new Error(`${where}: sequence ${key} is a yearly counter of sequence ${owner}`)
    }
    const tables = new Set(next.all().map((resource) => resource.name))
    for (const resource of next.all())
      for (const [key, field] of Object.entries(resource.fields)) {
        if (field.type !== 'manyToMany') continue
        const { table } = joinTable(resource.name, key, field)
        if (tables.has(table)) throw new Error(`Duplicate table name: ${table}`)
        tables.add(table)
      }
    for (const resource of next.all()) {
      for (const key of scopeParents(resource)) {
        const field = resource.fields[key]
        if (field.type === 'belongsTo' && !next.get(field.resource).scoped)
          throw new Error(
            key === resource.scope!.from
              ? `${resource.name}: scope.from must reference a scoped resource`
              : `${resource.name}: scope.or ${key} must reference a scoped resource`
          )
      }
      for (const field of Object.values(resource.fields)) {
        if (field.type !== 'belongsTo' && field.type !== 'hasMany' && field.type !== 'manyToMany')
          continue
        const target = next.get(field.resource)
        const owner = next.owner(resource.name)
        const targetOwner = next.owner(target.name)
        if (owner !== targetOwner && !next.#modules.get(owner)!.dependsOn.includes(targetOwner))
          throw new Error(`Undeclared dependency: ${owner} -> ${targetOwner}`)
        if (field.type === 'hasMany' && owner !== targetOwner)
          throw new Error('Inline children must belong to the same module')
        if (field.type === 'hasMany' && !(field.foreignKey in target.fields))
          throw new Error(`Missing child foreign key: ${field.foreignKey}`)
      }
      for (const [key, field] of Object.entries(resource.fields))
        if (
          field.type === 'belongsTo' &&
          field.related &&
          Object.values(next.get(field.resource).fields).some(
            (parent) =>
              parent.type === 'hasMany' &&
              parent.resource === resource.name &&
              parent.foreignKey === key
          )
        )
          throw new Error(
            `${resource.name}.${key}: related repeats the inline ${field.resource} list of these records`
          )
      // A related column (ADR 062) shows a field the target itself serializes, of a type that
      // displays without another lookup; the target's rules decide who sees it.
      for (const key of new Set([
        ...(resource.listColumns ?? []),
        ...(resource.showColumns ?? []),
      ])) {
        if (!key.includes('.')) continue
        const [link, name] = key.split('.')
        const target = next.get((resource.fields[link] as { resource: string }).resource)
        const shown = target.fields[name]
        const serialized = target.serialize ?? [...target.list, ...target.show]
        if (!shown || !serialized.includes(name))
          throw new Error(
            `${resource.name}: related column ${key} names a field ${target.name} does not show`
          )
        if (!RELATED_COLUMN_TYPES.includes(shown.type))
          throw new Error(
            `${resource.name}: related column ${key} cannot show a ${shown.type} field`
          )
      }
      for (const [key, field] of Object.entries(resource.fields))
        if (field.type === 'belongsTo' && field.choices)
          try {
            if ('orgPath' in field.choices.where) throw new Error('cannot name orgPath')
            choiceSql(field.choices.where, next.get(field.resource), 1)
          } catch (error) {
            throw new Error(`${resource.name}.${key}: choices ${(error as Error).message}`)
          }
      assertPrintTemplateColumns(resource, next)
    }
    // A relation condition in a shipped role (`'plan.user'`) must cross one belongsTo of its
    // subject to a field that accepts conditions; refused here, before any role is installed.
    const lookup = (name: string) => (next.has(name) ? next.get(name) : undefined)
    for (const module of next.#modules.values())
      for (const role of module.defaultRoles ?? [])
        for (const rule of role.rules)
          for (const [field, value] of Object.entries(rule.conditions ?? {})) {
            const condition = { [field]: value } as Conditions
            // '$role.unit' names the unit a role is assigned at (ADR 064): an orgUnit field,
            // alone, in an allow rule.
            if (usesRoleUnit(condition)) {
              const misuse = rule.inverted
                ? 'inverted rules cannot use $role.unit'
                : roleUnitMisuse(lookup(rule.subject), condition, lookup)
              if (misuse)
                throw new Error(
                  `Module ${module.name}: role ${role.key} condition ${field}: ${misuse}`
                )
            }
            if (!field.includes('.')) continue
            try {
              const subject = lookup(rule.subject)
              if (!subject) throw new Error('relation conditions need a resource subject')
              if (rule.inverted) throw new Error('inverted rules cannot use relation conditions')
              if (usesActor(condition) && !actorConditionField(subject, field, lookup))
                throw new Error('$actor.id needs a user, createdBy or updatedBy target field')
              // The current user is an id at request time; validate the placeholder as one.
              conditionSql(
                resolveRoleUnitConditions(resolveActorConditions(condition, 1), [1]),
                subject,
                lookup
              )
            } catch (error) {
              throw new Error(
                `Module ${module.name}: role ${role.key} condition ${field}: ${(error as Error).message}`
              )
            }
          }
    this.#resources = next.#resources
    this.#owners = next.#owners
    this.#modules = next.#modules
    return this
  }
  get(name: string) {
    const resource = this.#resources.get(name)
    if (!resource) throw new Error(`Unknown resource: ${name}`)
    return resource
  }
  has(name: string) {
    return this.#resources.has(name)
  }
  all() {
    return [...this.#resources.values()]
  }
  owner(name: string) {
    this.get(name)
    return this.#owners.get(name)!
  }
  modules() {
    return [...this.#modules.values()]
  }
  /**
   * The declared organization unit types (ADR 057 §1), or undefined when no module declares
   * them and types stay free text.
   */
  orgUnitTypes(): readonly OrgUnitType[] | undefined {
    return this.modules().find((module) => module.orgUnitTypes)?.orgUnitTypes
  }
  /** Where a unit code is unique (ADR 057 §3); `'system'` unless a module declares `'type'`. */
  orgUnitCodeScope(): 'system' | 'type' {
    return this.modules().find((module) => module.orgUnitCode)?.orgUnitCode?.unique ?? 'system'
  }
  /** The unit profile resources (ADR 057 §2), in registration order. */
  orgUnitProfiles() {
    return this.all().filter((resource) => resource.orgUnitProfile !== undefined)
  }
  /** Resources declared `personProfile: true` (ADR 058 §7), in registration order. */
  personProfiles() {
    return this.all().filter((resource) => resource.personProfile === true)
  }
  /** Workflow definitions declared by registered modules, validated against their resources. */
  workflows() {
    return this.modules().flatMap((module) => {
      for (const workflow of module.workflows ?? [])
        if (this.owner(workflow.resource) !== module.name)
          throw new Error(
            `Workflow ${workflow.name} must belong to the module of ${workflow.resource}`
          )
      return [...(module.workflows ?? [])]
    })
  }
}

/** A page key: a lower-case letter, then lower-case letters, digits and `_`. */
const PAGE_KEY = /^[a-z][a-z0-9_]{0,62}$/
/** A page address: `/<module>` or beneath it, plain segments without parameters or a query. */
const PAGE_SEGMENT = /^[a-z0-9][a-z0-9_-]*$/

/**
 * First address segments the framework and the starter serve themselves. A module with one
 * of these names cannot have pages: its `/<module>` routes would collide with theirs.
 */
export const FRAMEWORK_PATHS: readonly string[] = [
  'account',
  'admin',
  'api',
  'approvals',
  'assets',
  'assistant',
  'attachments',
  'auth',
  'dashboards',
  'delegations',
  'health',
  'impersonation',
  'imports',
  'invitations',
  'login',
  'logout',
  'my_tasks',
  'notifications',
  'oauth',
  'password',
  'resources',
  'setup',
  'signup',
  'tokens',
  'uploads',
  'users',
  'webhooks',
  'workflows',
]

/** The base address of an application's pages (#217). */
export function moduleBasePath(module: string) {
  return `/${module}`
}

/**
 * Validates `Module.pages` (#217): unique keys, an Arabic label, a plain route under the
 * module's base path, and a resource of the module (or a module it depends on) that offers
 * the action deciding who sees the tab.
 */
function assertModulePages(registry: ResourceRegistry, module: Module) {
  const keys = new Set<string>()
  const routes = new Set<string>()
  const base = moduleBasePath(module.name)
  if (module.pages?.length && FRAMEWORK_PATHS.includes(module.name))
    throw new Error(
      `Module ${module.name}: its pages would be served at ${base}, an address of the framework`
    )
  for (const page of module.pages ?? []) {
    const where = `Module ${module.name}: page ${String(page?.key)}`
    if (typeof page?.key !== 'string' || !PAGE_KEY.test(page.key))
      throw new Error(`${where}: invalid page key`)
    if (keys.has(page.key)) throw new Error(`Module ${module.name}: duplicate page ${page.key}`)
    keys.add(page.key)
    assertLabel(page.label, `${where}: label`)
    const route = page.route
    if (
      typeof route !== 'string' ||
      !(route === base || route.startsWith(`${base}/`)) ||
      !route
        .slice(base.length)
        .split('/')
        .slice(1)
        .every((segment) => PAGE_SEGMENT.test(segment))
    )
      throw new Error(`${where}: route must be ${base} or a plain address beneath it`)
    if (routes.has(route)) throw new Error(`Module ${module.name}: duplicate page route ${route}`)
    routes.add(route)
    if (typeof page.resource !== 'string' || !registry.has(page.resource))
      throw new Error(`${where}: unknown resource ${String(page.resource)}`)
    const owner = registry.owner(page.resource)
    if (owner !== module.name && !module.dependsOn.includes(owner))
      throw new Error(`Undeclared dependency: ${module.name} -> ${owner}`)
    const action = page.action ?? 'view'
    if (!registry.get(page.resource).actions.includes(action))
      throw new Error(`${where}: ${page.resource} does not offer ${action}`)
    if (page.icon !== undefined && (typeof page.icon !== 'string' || !page.icon.trim()))
      throw new Error(`${where}: icon must be a non-empty key`)
    // `tabs` names pages and resource lists alike, so a key may not be both.
    if (module.resources.some((resource) => resource.name === page.key))
      throw new Error(`${where}: the key names a resource of the module`)
  }
  if (module.tabs === undefined) return
  const tabs = new Set([...keys, ...module.resources.map((resource) => resource.name)])
  const seen = new Set<string>()
  for (const tab of module.tabs) {
    if (typeof tab !== 'string' || !tabs.has(tab))
      throw new Error(`Module ${module.name}: tabs names no page or resource: ${String(tab)}`)
    if (seen.has(tab)) throw new Error(`Module ${module.name}: tabs repeats ${tab}`)
    seen.add(tab)
  }
}

/**
 * Validates `Module.links` (#239): an existing other application, an existing tab of it (page
 * key or resource name), an Arabic label when given, and no link twice.
 */
function assertModuleLinks(registry: ResourceRegistry, module: Module) {
  const seen = new Set<string>()
  for (const link of module.links ?? []) {
    const where = `Module ${module.name}: link ${String(link?.module)}`
    const target = registry.modules().find((candidate) => candidate.name === link?.module)
    if (!target) throw new Error(`${where}: unknown application`)
    if (target.name === module.name) throw new Error(`${where}: links to itself`)
    if (
      link.tab !== undefined &&
      !(target.pages ?? []).some((page) => page.key === link.tab) &&
      !target.resources.some((resource) => resource.name === link.tab)
    )
      throw new Error(`${where}: ${String(link.tab)} is no page or resource of it`)
    if (link.label !== undefined) assertLabel(link.label, `${where}: label`)
    const key = `${target.name} ${link.tab ?? ''}`
    if (seen.has(key)) throw new Error(`${where}: declared twice`)
    seen.add(key)
  }
}

/** Each orgUnit field's `types` names declared unit types (ADR 057 §4). */
function assertOrgUnitFields(registry: ResourceRegistry) {
  const declared = new Set(registry.orgUnitTypes()?.map((type) => type.key) ?? [])
  for (const resource of registry.all())
    for (const [key, field] of Object.entries(resource.fields)) {
      if (field.type !== 'orgUnit' || !field.types) continue
      for (const type of field.types)
        if (!declared.has(type))
          throw new Error(
            `${resource.name}.${key}: types names ${type}, which is not a declared unit type`
          )
    }
}

/** An organization unit type key: what `org_units.type` stores (ADR 057 §1). */
const ORG_UNIT_TYPE_KEY = /^[a-z][a-z0-9_]{0,39}$/

/**
 * Validates `Module.orgUnitTypes` and `Module.orgUnitCode` (ADR 057 §1, §3): one declaring
 * module, well-formed unique keys with an Arabic label, `parents` naming declared keys or
 * `null`, and a code scope of `'system'` or `'type'`.
 */
function assertOrgUnitTypes(modules: readonly Module[]) {
  const declaring = modules.filter(
    (module) => module.orgUnitTypes !== undefined || module.orgUnitCode !== undefined
  )
  if (declaring.length > 1)
    throw new Error(
      `orgUnitTypes or orgUnitCode is declared by ${declaring.map((module) => module.name).join(' and ')}; only the organization application declares them`
    )
  const [module] = declaring
  if (!module) return
  if (
    module.orgUnitCode !== undefined &&
    !['system', 'type'].includes(module.orgUnitCode?.unique as string)
  )
    throw new Error(`Module ${module.name}: orgUnitCode.unique must be 'system' or 'type'`)
  if (module.orgUnitTypes === undefined) return
  const types = module.orgUnitTypes
  if (!Array.isArray(types) || !types.length)
    throw new Error(`Module ${module.name}: orgUnitTypes needs at least one type`)
  const keys = new Set<string>()
  for (const type of types) {
    if (typeof type?.key !== 'string' || !ORG_UNIT_TYPE_KEY.test(type.key))
      throw new Error(`Module ${module.name}: invalid org unit type key ${String(type?.key)}`)
    if (keys.has(type.key))
      throw new Error(`Module ${module.name}: duplicate org unit type ${type.key}`)
    keys.add(type.key)
    assertLabel(type.label, `Module ${module.name}: org unit type ${type.key}`)
  }
  for (const type of types) {
    if (type.parents === undefined) continue
    if (!Array.isArray(type.parents) || !type.parents.length)
      throw new Error(`Module ${module.name}: org unit type ${type.key} needs parents or none`)
    for (const parent of type.parents)
      if (parent !== null && !keys.has(parent))
        throw new Error(
          `Module ${module.name}: org unit type ${type.key} names unknown parent ${String(parent)}`
        )
  }
}

/**
 * Unit profiles (ADR 057 §2): `types` names declared unit types, and no profile links
 * another profile (each describes the unit; one profile's facts never hang off another's).
 */
function assertOrgUnitProfiles(registry: ResourceRegistry) {
  const declared = registry.orgUnitTypes()?.map((type) => type.key)
  for (const resource of registry.orgUnitProfiles()) {
    for (const type of resource.orgUnitProfile?.types ?? [])
      if (!declared?.includes(type))
        throw new Error(
          `${resource.name}: orgUnitProfile.types names ${type}, which is not a declared unit type`
        )
    for (const [key, field] of Object.entries(resource.fields))
      if (
        (field.type === 'belongsTo' || field.type === 'manyToMany') &&
        registry.has(field.resource) &&
        registry.get(field.resource).orgUnitProfile !== undefined
      )
        throw new Error(
          `${resource.name}.${key}: E_PROFILE_STRUCTURAL_FIELD a unit profile does not link another profile (${field.resource}); both describe units, so reference the unit instead`
        )
  }
}
