import type { Field, Label, Resource, ResourceInput } from './types.js'
import { RECORD_FEATURES } from './features.js'
import { assertTitle } from '../admin/record_title.js'
import { isDynamicDefault } from './dynamic.js'
import {
  MULTIPLE_ATTACHMENT_MAX,
  canonicalDate,
  decimalShape,
  fieldValue,
  isMultipleAttachment,
} from './values.js'
import { assertPrintTemplates } from '../integrations/print_templates.js'
import { sequenceFormatProblem } from '../services/settings.js'

export function identifier(value: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(value)) throw new Error(`Unsafe SQL identifier: ${value}`)
  // PostgreSQL silently truncates longer names, so two distinct names could collide.
  if (value.length > 63)
    throw new Error(`SQL identifier longer than 63 bytes (PostgreSQL limit): ${value}`)
  return value
}
const columns = new Map<string, string>()
/** camelCase field key → snake_case column; validated once and memoized (hot in row mapping). */
export function columnName(name: string): string {
  const cached = columns.get(name)
  if (cached !== undefined) return cached
  const column = identifier(name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`))
  if (columns.size < 10000) columns.set(name, column)
  return column
}

/**
 * The join table of a manyToMany field: `table`, or `<owner>_<key in snake_case>`. Its
 * columns are `<owner>_id` and `<target>_id` (`related_id` when a resource links itself).
 */
export function joinTable(owner: string, key: string, field: { resource: string; table?: string }) {
  return {
    table: identifier(field.table ?? `${owner}_${columnName(key)}`),
    owner: identifier(`${owner}_id`),
    target: field.resource === owner ? 'related_id' : identifier(`${field.resource}_id`),
  }
}

/**
 * Arabic is required; every other language is optional, but a language a label
 * names must have text (an empty `en: ''` is a mistake, not an omission).
 */
export function assertLabel(label: Label | undefined, context: string) {
  if (!label || typeof label.ar !== 'string' || !label.ar.trim())
    throw new Error(`${context} needs Arabic text`)
  for (const [language, text] of Object.entries(label))
    if (typeof text !== 'string' || !text.trim())
      throw new Error(`${context} needs Arabic text; ${language} is optional but cannot be empty`)
}

const RESERVED = [
  'id',
  'orgUnitId',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
  'deletedAt',
  'version',
  'docStatus',
  'amendedFromId',
]
/** Types whose value is not a single column: they cannot be sorted, searched or unique. */
const COLLECTIONS = ['hasMany', 'manyToMany', 'multiSelect']
const TEXT_TYPES = ['string', 'text', 'email', 'url', 'phone']
const NUMBER_TYPES = ['integer', 'money', 'decimal', 'percent']
/** Types that cannot declare a default: ids differ between deployments, files are uploads. */
const NO_DEFAULT = ['hasMany', 'manyToMany', 'belongsTo', 'user', 'orgUnit', 'attachment', 'json']

const isCount = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0

/** Constraint, option, default and visibility props of one field, checked at definition time. */
function assertFieldProps(name: string, key: string, field: Field, fields: Record<string, Field>) {
  const context = `${name}.${key}`
  const raw = field as Field & Record<string, unknown>
  if (TEXT_TYPES.includes(field.type)) {
    for (const bound of ['min', 'max'] as const)
      if (raw[bound] !== undefined && !isCount(raw[bound]))
        throw new Error(`${context}: ${bound} must be a non-negative integer length`)
    if (raw.pattern !== undefined) {
      if (typeof raw.pattern !== 'string') throw new Error(`${context}: pattern must be a string`)
      try {
        new RegExp(raw.pattern)
      } catch {
        throw new Error(`${context}: pattern is not a valid regular expression`)
      }
    }
    if (raw.format !== undefined && !['email', 'url', 'phone'].includes(String(raw.format)))
      throw new Error(`${context}: format must be email, url or phone`)
  }
  if (raw.display !== undefined) {
    if (field.type !== 'integer') throw new Error(`${context}: only integer fields have display`)
    if (raw.display !== 'plain') throw new Error(`${context}: display must be 'plain'`)
  }
  if (field.type === 'decimal' || field.type === 'percent') {
    const { precision, scale } = decimalShape(field)
    if (!Number.isSafeInteger(precision) || precision < 1 || precision > 1000)
      throw new Error(`${context}: precision must be an integer from 1 to 1000`)
    if (!Number.isSafeInteger(scale) || scale < 0 || scale > precision)
      throw new Error(`${context}: scale must be an integer from 0 to precision`)
  }
  if (NUMBER_TYPES.includes(field.type))
    for (const bound of ['min', 'max'] as const)
      if (raw[bound] !== undefined)
        try {
          fieldValue({ ...field, min: undefined, max: undefined } as Field, raw[bound])
        } catch {
          throw new Error(`${context}: ${bound} must be a valid ${field.type} value`)
        }
  if (field.type === 'enum' || field.type === 'multiSelect') {
    if (!Array.isArray(field.options) || !field.options.length)
      throw new Error(`${context}: options must list at least one choice`)
    const values = new Set<string>()
    for (const option of field.options) {
      if (typeof option?.value !== 'string' || !option.value || option.value.length > 255)
        throw new Error(`${context}: option values must be non-empty strings (255 at most)`)
      if (values.has(option.value)) throw new Error(`${context}: duplicate option ${option.value}`)
      values.add(option.value)
      assertLabel(option.label, `${context}: option ${option.value}`)
    }
    if (field.type === 'multiSelect')
      for (const bound of ['min', 'max'] as const)
        if (field[bound] !== undefined && !isCount(field[bound]))
          throw new Error(`${context}: ${bound} must be a non-negative integer count`)
  }
  if (raw.choices !== undefined) {
    // The conditions are checked against the target's fields when the registry is built.
    const choices = raw.choices as { where?: unknown } | null
    if (field.type !== 'belongsTo')
      throw new Error(`${context}: only belongsTo fields have choices`)
    if (
      !choices ||
      typeof choices !== 'object' ||
      Array.isArray(choices) ||
      Object.keys(choices).some((option) => option !== 'where') ||
      !choices.where ||
      typeof choices.where !== 'object' ||
      Array.isArray(choices.where) ||
      !Object.keys(choices.where).length
    )
      throw new Error(`${context}: choices must be { where: conditions on the target }`)
  }
  if (raw.related !== undefined) {
    // The target and its module dependency are checked when the registry is built.
    const related = raw.related as { label?: unknown } | null
    if (field.type !== 'belongsTo')
      throw new Error(`${context}: only belongsTo fields have related`)
    if (
      !related ||
      typeof related !== 'object' ||
      Array.isArray(related) ||
      Object.keys(related).some((option) => option !== 'label')
    )
      throw new Error(`${context}: related must be { label }`)
    assertLabel(related.label as Label, `${context}: related label`)
  }
  if (raw.types !== undefined) {
    // The keys are checked against the declared unit types when the registry is built.
    if (field.type !== 'orgUnit') throw new Error(`${context}: only orgUnit fields have types`)
    const types: unknown = raw.types
    if (
      !Array.isArray(types) ||
      !types.length ||
      types.some((type) => typeof type !== 'string' || !type) ||
      new Set(types).size !== types.length
    )
      throw new Error(`${context}: types must list distinct unit type keys`)
  }
  if (field.type === 'manyToMany') {
    identifier(field.resource)
    // Required means at least one linked record; persist() checks it.
    joinTable(name, key, field)
  }
  if (field.type === 'attachment') {
    if (raw.multiple !== undefined && typeof raw.multiple !== 'boolean')
      throw new Error(`${context}: multiple must be true or false`)
    if (raw.max !== undefined) {
      if (!field.multiple) throw new Error(`${context}: max needs multiple: true`)
      if (
        !Number.isSafeInteger(raw.max) ||
        Number(raw.max) < 1 ||
        Number(raw.max) > MULTIPLE_ATTACHMENT_MAX
      )
        throw new Error(
          `${context}: max must be an integer from 1 to ${MULTIPLE_ATTACHMENT_MAX} files`
        )
    }
  }
  if (raw.unique !== undefined && typeof raw.unique !== 'boolean') {
    const unique = raw.unique as Record<string, unknown> | null
    if (
      !unique ||
      typeof unique !== 'object' ||
      Array.isArray(unique) ||
      Object.keys(unique).some((option) => option !== 'ignoreCase') ||
      typeof unique.ignoreCase !== 'boolean'
    )
      throw new Error(`${context}: unique must be true, false or { ignoreCase: boolean }`)
    if (unique.ignoreCase && !TEXT_TYPES.includes(field.type))
      throw new Error(
        `${context}: unique.ignoreCase applies to string, text, email, url and phone fields only`
      )
  }
  if (COLLECTIONS.includes(field.type) || isMultipleAttachment(field))
    for (const flag of ['sortable', 'searchable', 'unique'] as const)
      if (field[flag]) throw new Error(`${context}: ${field.type} fields cannot be ${flag}`)
  if (
    field.searchable &&
    !['string', 'text', 'email', 'url', 'phone', 'enum', 'lookup'].includes(field.type)
  )
    throw new Error(`${context}: only text fields can be searchable`)
  if (field.type === 'date' || field.type === 'datetime') {
    const tokens = field.type === 'date' ? ['today'] : ['today', 'now']
    for (const bound of ['min', 'max'] as const)
      if (
        raw[bound] !== undefined &&
        !tokens.includes(raw[bound] as string) &&
        !canonicalDate(raw[bound], field.type)
      )
        throw new Error(
          `${context}: ${bound} must be a canonical ${field.type} or ${tokens.map((token) => `'${token}'`).join(' or ')}`
        )
    if (
      field.min !== undefined &&
      field.max !== undefined &&
      !tokens.includes(field.min) &&
      !tokens.includes(field.max) &&
      field.min > field.max
    )
      throw new Error(`${context}: min is after max`)
    // A fixed default must satisfy the fixed limits (write.ts checks them on every save).
    const value = typeof field.default === 'string' ? field.default : undefined
    if (
      value !== undefined &&
      !(field.type === 'date' && value === 'today') &&
      ((field.min !== undefined && !tokens.includes(field.min) && value < field.min) ||
        (field.max !== undefined && !tokens.includes(field.max) && value > field.max))
    )
      throw new Error(`${context}: the default is outside min and max`)
  }
  if (raw.sequenceFormat !== undefined) {
    if (!field.sequence) throw new Error(`${context}: sequenceFormat needs sequence`)
    const problem = sequenceFormatProblem(raw.sequenceFormat)
    if (problem) throw new Error(`${context}: ${problem}`)
  }
  if (field.default !== undefined) {
    if (NO_DEFAULT.includes(field.type) || field.sequence)
      throw new Error(`${context}: ${field.type} fields cannot declare a default`)
  }
  if (field.default !== undefined && !isDynamicDefault(field)) {
    if (Array.isArray(field.default) !== (field.type === 'multiSelect'))
      throw new Error(`${context}: only multiSelect defaults are arrays`)
    if (field.default !== null)
      try {
        const stored = fieldValue(field, field.default)
        if (field.type !== 'multiSelect' && stored !== field.default)
          throw new Error('not canonical')
      } catch {
        throw new Error(`${context}: the default is not a valid canonical ${field.type} value`)
      }
  }
  if (field.visibleWhen !== undefined) {
    if (
      !field.visibleWhen ||
      typeof field.visibleWhen !== 'object' ||
      Array.isArray(field.visibleWhen)
    )
      throw new Error(`${context}: visibleWhen must map sibling fields to values`)
    for (const [sibling, expected] of Object.entries(field.visibleWhen)) {
      const controller = fields[sibling]
      if (!controller || sibling === key)
        throw new Error(`${context}: visibleWhen names unknown field ${sibling}`)
      if (['hasMany', 'manyToMany', 'json', 'attachment'].includes(controller.type))
        throw new Error(`${context}: visibleWhen cannot depend on ${controller.type} ${sibling}`)
      for (const value of Array.isArray(expected) ? expected : [expected]) {
        if (value === null) continue
        if (!['string', 'number', 'boolean'].includes(typeof value))
          throw new Error(`${context}: visibleWhen values must be scalars`)
        // Each value is a canonical value of the controlling field (an option of an
        // enum or multiSelect), so the rule compares stored values exactly.
        let stored: unknown
        try {
          stored =
            controller.type === 'multiSelect'
              ? (
                  fieldValue({ ...controller, min: undefined, max: undefined }, [
                    value,
                  ]) as unknown[]
                )[0]
              : fieldValue({ ...controller, min: undefined, max: undefined } as Field, value)
        } catch {
          throw new Error(
            `${context}: visibleWhen ${sibling} = ${JSON.stringify(value)} is not a valid ${controller.type} value`
          )
        }
        if (stored !== value)
          throw new Error(
            `${context}: visibleWhen ${sibling} must use the canonical value ${JSON.stringify(stored)}`
          )
      }
    }
  }
}

/** Field keys a unit profile may not use: they are the unit's own facts (ADR 057 §2). */
export const PROFILE_STRUCTURAL_KEYS = [
  'name',
  'type',
  'kind',
  'code',
  'parent',
  'parentid',
  'path',
]

/** Field keys a person profile may not use: they are the person's identity (ADR 058 §7). */
export const PROFILE_IDENTITY_KEYS = [
  'name',
  'fullname',
  'email',
  'password',
  'phone',
  'disabledat',
]

/** The person of a person profile: required, chosen on create and fixed afterwards. */
export const PERSON_PROFILE_FIELD = {
  type: 'user',
  label: { ar: 'الشخص', en: 'Person' },
  required: true,
} as const satisfies Field

/**
 * A person profile (ADR 058 §7) gets its `person` field and shows it first; a declared
 * `person` must be a required user field. Identity keys and a second profile kind are refused.
 */
function withPersonProfile<F extends Record<string, Field>>(
  input: ResourceInput<F>
): ResourceInput<F> {
  if (input.personProfile === undefined || input.personProfile === false) return input
  if (input.personProfile !== true)
    throw new Error(`${input.name}: personProfile must be true or false`)
  if (input.orgUnitProfile !== undefined)
    throw new Error(`${input.name}: a resource is a unit profile or a person profile, not both`)
  for (const key of Object.keys(input.fields))
    if (PROFILE_IDENTITY_KEYS.includes(key.toLowerCase()))
      throw new Error(
        `${input.name}: E_PROFILE_IDENTITY_FIELD the field ${key} copies the person's identity; read it from the person or use another key (jobTitle, not name)`
      )
  const declared = (input.fields as Record<string, Field>).person
  if (declared && (declared.type !== 'user' || !declared.required))
    throw new Error(`${input.name}: a person profile's person field must be a required user field`)
  const first = <K extends string>(keys: readonly K[]) =>
    (keys.includes('person' as K) ? keys : ['person', ...keys]) as readonly K[]
  return {
    ...input,
    fields: (declared ? input.fields : { person: PERSON_PROFILE_FIELD, ...input.fields }) as F,
    list: first(input.list),
    form: first(input.form),
    show: first(input.show),
  }
}

/**
 * The belongsTo fields whose record decides the unit of a scope-inheriting resource, in
 * order: `scope.from`, then `scope.or` (#132). The first non-empty one decides.
 */
export function scopeParents(resource: Pick<Resource, 'scope'>): string[] {
  return resource.scope ? [resource.scope.from, ...(resource.scope.or ?? [])] : []
}

/**
 * Inherited scope (ADR 029): `from` names a belongsTo, required unless `or` or `fallback`
 * covers the records without it; `or` lists further distinct belongsTo fields; `fallback`
 * is `'root'`. The registry checks that every parent resource is scoped.
 */
function assertScope(input: ResourceInput<Record<string, Field>>) {
  const scope = input.scope!
  const fields = input.fields as Record<string, Field>
  if (!input.scoped) throw new Error(`${input.name}: scope.from requires scoped: true`)
  if (scope.fallback !== undefined && scope.fallback !== 'root')
    throw new Error(`${input.name}: scope.fallback must be 'root'`)
  if (scope.or !== undefined) {
    if (!Array.isArray(scope.or) || !scope.or.length)
      throw new Error(`${input.name}: scope.or must list one or more belongsTo fields`)
    const seen = new Set([scope.from])
    for (const key of scope.or) {
      if (fields[key]?.type !== 'belongsTo')
        throw new Error(`${input.name}: scope.or must name belongsTo fields, not ${String(key)}`)
      if (seen.has(key)) throw new Error(`${input.name}: scope.or repeats the parent ${key}`)
      seen.add(key)
    }
  }
  const parent = fields[scope.from]
  const optional = scope.or !== undefined || scope.fallback !== undefined
  if (parent?.type !== 'belongsTo' || (!parent.required && !optional))
    throw new Error(
      optional
        ? `${input.name}: scope.from must name a belongsTo field`
        : `${input.name}: scope.from must name a required belongsTo field`
    )
}

/**
 * A unit profile is scoped, takes its unit directly (no `scope.from`) and stores no
 * structural fact. Declared `types` are checked against the unit types by the registry.
 */
function assertOrgUnitProfile(input: ResourceInput<Record<string, Field>>) {
  const profile = input.orgUnitProfile
  const fail = (message: string) => {
    throw new Error(`${input.name}: E_PROFILE_STRUCTURAL_FIELD ${message}`)
  }
  if (typeof profile !== 'object' || profile === null)
    throw new Error(`${input.name}: orgUnitProfile must be an object`)
  if (!input.scoped) throw new Error(`${input.name}: orgUnitProfile requires scoped: true`)
  if (input.scope)
    throw new Error(
      `${input.name}: orgUnitProfile takes its unit directly, not scope.from, scope.or or scope.fallback`
    )
  const types = profile.types
  if (
    types !== undefined &&
    (!Array.isArray(types) ||
      !types.length ||
      types.some((type) => typeof type !== 'string') ||
      new Set(types).size !== types.length)
  )
    throw new Error(`${input.name}: orgUnitProfile.types must list distinct unit type keys`)
  for (const key of Object.keys(input.fields))
    if (PROFILE_STRUCTURAL_KEYS.includes(key.toLowerCase()))
      fail(
        `the field ${key} names a fact of the unit itself; reference the unit's own ${key} or use another key (tradeName, not name)`
      )
}

export function defineResource<const F extends Record<string, Field>>(
  input: ResourceInput<F>
): ResourceInput<F> & Resource {
  identifier(input.name)
  return defineNormalized(withPersonProfile(input))
}

/** defineResource after the person profile's own field is in place. */
function defineNormalized<const F extends Record<string, Field>>(
  input: ResourceInput<F>
): ResourceInput<F> & Resource {
  if ('customFields' in input)
    throw new Error(
      `${input.name}: the customFields option was removed (nothing read or wrote the column). ` +
        'Delete it from the definition; an existing custom_fields column is left untouched.'
    )
  if (typeof input.scoped !== 'boolean') throw new Error(`${input.name}: scoped must be explicit`)
  if (input.nav !== undefined && typeof input.nav !== 'boolean')
    throw new Error(`${input.name}: nav must be true or false`)
  assertLabel(input.label, `${input.name}: label`)
  for (const optional of [input.recordLabel, input.createLabel])
    if (optional) assertLabel(optional, `${input.name}: recordLabel and createLabel`)
  for (const [key, field] of Object.entries(input.fields)) {
    columnName(key)
    identifier(field.column ?? columnName(key))
    if (RESERVED.includes(key)) throw new Error(`Reserved field: ${key}`)
    assertLabel(field.label, `${key}: label`)
    assertFieldProps(input.name, key, field, input.fields)
  }
  for (const keys of [input.list, input.show])
    for (const key of keys)
      if (key.includes('.')) assertRelatedColumn(input.name, key, input.fields)
  for (const keys of [
    input.list.filter((key) => !key.includes('.')),
    input.form,
    input.show.filter((key) => !key.includes('.')),
    input.hidden ?? [],
    input.serialize ?? [],
  ]) {
    for (const key of keys) if (!(key in input.fields)) throw new Error(`Unknown field: ${key}`)
  }
  for (const keys of input.unique ?? []) {
    if (!Array.isArray(keys) || keys.length < 2 || new Set(keys).size !== keys.length)
      throw new Error(`${input.name}: each unique combination needs two or more distinct fields`)
    for (const key of keys) {
      if (key === 'orgUnitId' && input.scoped) continue
      const field = (input.fields as Record<string, Field>)[key]
      if (
        !field ||
        COLLECTIONS.includes(field.type) ||
        field.type === 'json' ||
        isMultipleAttachment(field)
      )
        throw new Error(`${input.name}: unique combination names unknown or unstored field ${key}`)
    }
    const columnsOf = keys.map((key) =>
      key === 'orgUnitId'
        ? 'org_unit_id'
        : ((input.fields as Record<string, Field>)[key].column ?? columnName(key))
    )
    const index = `${input.name}_${columnsOf.join('_')}_active_unique`
    if (index.length > 63)
      throw new Error(
        `${input.name}: the unique index name ${index} is longer than 63 bytes (PostgreSQL limit); shorten the resource name or the field columns`
      )
  }
  if (input.scope) assertScope(input)
  if (input.orgUnitProfile !== undefined) assertOrgUnitProfile(input)
  if (input.defaultSort !== undefined) {
    const { field, direction } = input.defaultSort
    if (field !== 'id' && !(input.fields as Record<string, Field>)[field]?.sortable)
      throw new Error(`${input.name}: defaultSort must name id or a sortable field`)
    if (direction !== undefined && direction !== 'asc' && direction !== 'desc')
      throw new Error(`${input.name}: defaultSort direction must be asc or desc`)
  }
  assertTitle(input)
  assertPrintTemplates(input)
  if (input.features !== undefined) {
    const known = new Set<string>(RECORD_FEATURES)
    for (const feature of input.features)
      if (!known.has(feature)) throw new Error(`${input.name}: unknown record feature ${feature}`)
    if (new Set(input.features).size !== input.features.length)
      throw new Error(`${input.name}: features lists a feature twice`)
  }
  if (!input.submittable && input.actions.some((a) => ['submit', 'cancel', 'amend'].includes(a)))
    throw new Error('Document actions require submittable')
  if (input.cancel !== undefined) {
    if (!input.submittable || !input.actions.includes('cancel'))
      throw new Error(`${input.name}: cancel options require a submittable resource with cancel`)
    const key = input.cancel.reasonField
    if (key !== undefined) {
      const field = (input.fields as Record<string, Field>)[key]
      if (!field || (field.type !== 'string' && field.type !== 'text') || field.sequence)
        throw new Error(`${input.name}: cancel.reasonField must name a string or text field`)
    }
  }
  return Object.freeze({
    ...input,
    // Related columns (ADR 062) stay in listColumns/showColumns: every reader of list and show
    // (serialization, exports, print, OpenAPI) keeps seeing the resource's own fields only.
    list: input.list.filter((key) => !key.includes('.')),
    show: input.show.filter((key) => !key.includes('.')),
    listColumns: [...input.list],
    showColumns: [...input.show],
    version: input.version ?? input.submittable ?? false,
  })
}

/** Field types a related column may show (ADR 062): values that display without another lookup. */
export const RELATED_COLUMN_TYPES: readonly string[] = [
  'string',
  'text',
  'email',
  'phone',
  'url',
  'integer',
  'decimal',
  'money',
  'percent',
  'date',
  'datetime',
  'boolean',
  'enum',
]

/** `'<belongsTo>.<field>'` crosses exactly one belongsTo of this resource (ADR 062). */
function assertRelatedColumn(name: string, key: string, fields: Record<string, Field>) {
  const [link, field, ...rest] = key.split('.')
  if (rest.length || !link || !field || !/^[A-Za-z]\w*$/.test(field))
    throw new Error(`${name}: related column ${key} must be '<belongsTo>.<field>', one level`)
  if (fields[link]?.type !== 'belongsTo')
    throw new Error(`${name}: related column ${key} must start with a belongsTo field`)
}
