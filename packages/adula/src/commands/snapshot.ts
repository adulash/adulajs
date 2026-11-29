import type { Field, Resource } from '../resource/types.js'
import { decimalShape, uniqueIgnoresCase } from '../resource/values.js'

const EMBEDDED = /(createResourceTable\([^,]+,\s*)(\{[\s\S]*\})(\s*\)\s*\})/

/**
 * The keys every field type shares (see Field). Every other key belongs to one type, such
 * as a lookup's group, an enum's options or a string's format.
 */
const SHARED_FIELD_KEYS = new Set([
  'type',
  'label',
  'column',
  'required',
  'unique',
  'sortable',
  'searchable',
  'filterable',
  'permissionLevel',
  'sequence',
  'default',
  'visibleWhen',
])

/**
 * Every key specific to the field's type, as the definition sets it: the snapshot stays a
 * valid Field of that type (a lookup without its group fails tsc, #98) and keeps the
 * relation target, join table, options, numeric shape and limits.
 */
function typeSpecificKeys(field: Field): Record<string, unknown> {
  if (field.type === 'hasMany') return {}
  return Object.fromEntries(
    Object.entries(field).filter(
      ([key, value]) => !SHARED_FIELD_KEYS.has(key) && value !== undefined
    )
  )
}

/**
 * One field as a generated migration embeds it: type and label, every type-specific key
 * (relation target and join table, lookup group, options, numeric shape, limits), and the
 * shared keys that decide the table shape: column, constraints that become indexes or NOT
 * NULL, the column default and visibleWhen.
 */
export function fieldSnapshot(field: Field): Field {
  return {
    type: field.type,
    label: field.label,
    ...typeSpecificKeys(field),
    ...(field.column ? { column: field.column } : {}),
    ...(field.required ? { required: true } : {}),
    ...(field.unique ? { unique: uniqueIgnoresCase(field) ? { ignoreCase: true } : true } : {}),
    ...(field.searchable ? { searchable: true } : {}),
    ...(field.sequence ? { sequence: field.sequence } : {}),
    // The resolved numeric shape: replay never depends on the package's defaults.
    ...(field.type === 'decimal' || field.type === 'percent' ? decimalShape(field) : {}),
    // Decides nullability: a required field that visibleWhen may hide is a nullable column.
    ...(field.visibleWhen !== undefined ? { visibleWhen: field.visibleWhen } : {}),
    ...(field.default !== undefined && !Array.isArray(field.default)
      ? { default: field.default }
      : {}),
  } as Field
}

/**
 * The part of a resource definition createResourceTable reads, as a generated
 * create-migration embeds it. Labels are kept so the migration stays readable.
 */
export function resourceSnapshot(
  resource: Pick<Resource, 'name' | 'scoped' | 'version' | 'submittable' | 'fields' | 'unique'>
) {
  return {
    name: resource.name,
    scoped: resource.scoped,
    ...(resource.version ? { version: true } : {}),
    ...(resource.submittable ? { submittable: true } : {}),
    ...(resource.unique?.length ? { unique: resource.unique.map((keys) => [...keys]) } : {}),
    fields: Object.fromEntries(
      Object.entries(resource.fields)
        .filter(([, field]) => field.type !== 'hasMany')
        .map(([key, field]) => [key, fieldSnapshot(field)])
    ),
  }
}

/**
 * The relations of a snapshot whose target table is created by a generated
 * create-migration that runs after `file` (the migration runner's order): their foreign
 * keys would fail on a fresh database (#99). Targets without a generated create-migration
 * (core tables, hand-written ones), earlier ones and self-references are fine.
 */
export function laterRelationTargets(
  snapshot: ReturnType<typeof resourceSnapshot>,
  file: string,
  migrations: readonly { name: string; resource?: string }[]
): { field: string; target: string; migration: string }[] {
  const position = migrations.findIndex((migration) => migration.name === file)
  const later: { field: string; target: string; migration: string }[] = []
  for (const [key, field] of Object.entries(snapshot.fields)) {
    if ((field.type !== 'belongsTo' && field.type !== 'manyToMany') || !('resource' in field))
      continue
    const target = field.resource
    if (target === snapshot.name) continue
    const index = migrations.findIndex((migration) => migration.resource === target)
    if (index > position) later.push({ field: key, target, migration: migrations[index].name })
  }
  return later
}

/** The resource name embedded in a generated create-migration, if the source is one. */
export function embeddedResource(source: string): string | undefined {
  const embedded = EMBEDDED.exec(source)?.[2]
  if (!embedded) return undefined
  try {
    const parsed = JSON.parse(embedded)
    return typeof parsed?.name === 'string' ? parsed.name : undefined
  } catch {
    return undefined
  }
}

/** Replaces the embedded definition of a generated create-migration (#20). */
export function rewriteResourceSnapshot(
  source: string,
  snapshot: ReturnType<typeof resourceSnapshot>
) {
  if (embeddedResource(source) !== snapshot.name)
    throw new Error(`The migration does not embed the ${snapshot.name} definition`)
  return source.replace(
    EMBEDDED,
    (_, before: string, _old: string, after: string) =>
      `${before}${JSON.stringify(snapshot, null, 2)}${after}`
  )
}
