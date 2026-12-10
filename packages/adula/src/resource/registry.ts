import type { Module, Resource } from './types.js'
import { assertLabel, identifier, joinTable } from './define_resource.js'
import { assertPrintTemplateColumns } from '../integrations/print_templates.js'
import { choiceSql, conditionSql } from '../auth/sql.js'
import {
  actorConditionField,
  resolveActorConditions,
  usesActor,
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
    }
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
      if (resource.scope) {
        const field = resource.fields[resource.scope.from]
        if (field.type === 'belongsTo' && !next.get(field.resource).scoped)
          throw new Error(`${resource.name}: scope.from must reference a scoped resource`)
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
            if (!field.includes('.')) continue
            try {
              const subject = lookup(rule.subject)
              if (!subject) throw new Error('relation conditions need a resource subject')
              if (rule.inverted) throw new Error('inverted rules cannot use relation conditions')
              const condition = { [field]: value } as Conditions
              if (usesActor(condition) && !actorConditionField(subject, field, lookup))
                throw new Error('$actor.id needs a user, createdBy or updatedBy target field')
              // The current user is an id at request time; validate the placeholder as one.
              conditionSql(resolveActorConditions(condition, 1), subject, lookup)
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
