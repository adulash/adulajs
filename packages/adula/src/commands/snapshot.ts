import type { Field, Resource } from '../resource/types.js'
import { decimalShape, uniqueIgnoresCase } from '../resource/values.js'
import { staticDefault } from '../resource/dynamic.js'
import { columnName, identifier } from '../resource/define_resource.js'
import { fieldColumnType } from '../database/schema.js'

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
    ...(staticDefault(field) !== undefined && !Array.isArray(staticDefault(field))
      ? { default: staticDefault(field) }
      : {}),
  } as Field
}

/**
 * The part of a resource definition createResourceTable reads, as a generated
 * create-migration embeds it. Labels are kept so the migration stays readable.
 */
export function resourceSnapshot(
  resource: Pick<
    Resource,
    | 'name'
    | 'scoped'
    | 'version'
    | 'submittable'
    | 'fields'
    | 'unique'
    | 'orgUnitProfile'
    | 'personProfile'
  >
) {
  return {
    name: resource.name,
    scoped: resource.scoped,
    ...(resource.orgUnitProfile ? { orgUnitProfile: {} } : {}),
    ...(resource.personProfile ? { personProfile: true } : {}),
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

export type ResourceSnapshot = ReturnType<typeof resourceSnapshot>

/**
 * Relations kept out of a create-migration because their target table is created by a
 * later generated create-migration (#99). A generated additive migration adds them once
 * both tables exist; see deferredMigrationName and deferredMigrationSource.
 */
export type DeferredRelations = {
  resource: string
  /** The latest target create-migration (runner name): the deferred one runs after it. */
  after: string
  /** Each deferred field, its target and the later create-migration of that target. */
  links: { field: string; target: string; migration: string }[]
  fields: Record<string, Field>
  /** Composite unique keys that name a deferred field, as column names. */
  unique: string[][]
}

/**
 * Splits a create-migration snapshot so that `migration:run` succeeds on a fresh database
 * in the runner's order (#99): relations whose target is created by a later generated
 * create-migration, and composite unique keys naming them, move to a deferred additive
 * migration placed after the latest such target. Everything else stays in the
 * create-migration, including self-references (PostgreSQL creates a foreign key to the
 * table being created) and targets created earlier or by hand. A cycle (A links B and B
 * links A) resolves in the same way: the relation of whichever create-migration runs
 * first is deferred, and the other one links a table that already exists.
 */
export function deferLaterRelations(
  snapshot: ResourceSnapshot,
  file: string,
  migrations: readonly { name: string; resource?: string }[]
): { snapshot: ResourceSnapshot; deferred?: DeferredRelations } {
  const links = laterRelationTargets(snapshot, file, migrations)
  if (!links.length) return { snapshot }
  const keys = new Set(links.map((link) => link.field))
  const after = links
    .map((link) => link.migration)
    .reduce((latest, name) =>
      migrations.findIndex((migration) => migration.name === name) >
      migrations.findIndex((migration) => migration.name === latest)
        ? name
        : latest
    )
  const unique = snapshot.unique ?? []
  const deferredUnique = unique.filter((names) => names.some((key) => keys.has(key)))
  const keptUnique = unique.filter((names) => !names.some((key) => keys.has(key)))
  const kept: ResourceSnapshot = {
    ...snapshot,
    unique: keptUnique,
    fields: Object.fromEntries(Object.entries(snapshot.fields).filter(([key]) => !keys.has(key))),
  }
  if (!keptUnique.length) delete kept.unique
  return {
    snapshot: kept,
    deferred: {
      resource: snapshot.name,
      after,
      links,
      fields: Object.fromEntries(Object.entries(snapshot.fields).filter(([key]) => keys.has(key))),
      unique: deferredUnique.map((names) =>
        names.map((key) => columnOf(key, snapshot.fields[key]))
      ),
    },
  }
}

/**
 * The runner name of the deferred migration: in the folder of the latest target
 * create-migration (each migrations folder is sorted on its own, folders run in config
 * order), named `<target timestamp>_link_<resource>`. Lucid sorts file names with their
 * extension, plainly or with localeCompare (naturalSort); against
 * `<timestamp>_create_<target>.ts` the names first differ at `l` and `c`, so it runs after
 * the target in both modes. A name that merely extends the target's (`…_link_…`)
 * would not: localeCompare sorts `_` before the `.` of `.ts`. A target that does not start
 * with `<digits>_create_` is followed by `a_link_<resource>`, as letters sort after `.`
 * in both modes.
 */
export function deferredMigrationName(deferred: Pick<DeferredRelations, 'after' | 'resource'>) {
  const slash = Math.max(deferred.after.lastIndexOf('/'), deferred.after.lastIndexOf('\\'))
  const folder = deferred.after.slice(0, slash + 1)
  const base = deferred.after.slice(slash + 1)
  const stamp = /^(\d+)_create_/.exec(base)?.[1]
  return stamp
    ? `${folder}${stamp}_link_${deferred.resource}`
    : `${deferred.after}a_link_${deferred.resource}`
}

const DEFERRED = /^\/\/ Deferred relations of ([A-Za-z0-9_]+), generated by /m
const DEFERRED_ADDITION = /alterResourceTable\(db, '[^']+', (\{[\s\S]*?\n {4}\})\)/

/** The column of a field key, as resourceSchema names it. */
function columnOf(key: string, field: Field | undefined) {
  return key === 'orgUnitId' ? 'org_unit_id' : identifier(field?.column ?? columnName(key))
}

/**
 * The source of a deferred migration: alterResourceTable adds the relations (columns,
 * foreign keys, join tables, unique indexes), then NOT NULL is set on required columns,
 * which an additive migration otherwise leaves nullable. The table was created by a
 * pending migration of the same run, so it holds no rows unless a migration in between
 * inserted some; then SET NOT NULL fails and names the column. Without `deferred` the
 * source adds nothing: the snapshot command writes it over a deferred migration that is
 * no longer needed.
 */
export function deferredMigrationSource(resource: string, deferred?: DeferredRelations) {
  const lines: string[] = []
  if (deferred && Object.keys(deferred.fields).length) {
    const addition = {
      fields: deferred.fields,
      ...(deferred.unique.length ? { unique: deferred.unique } : {}),
    }
    lines.push(
      '    const db = this.db.getWriteClient()',
      `    await alterResourceTable(db, '${resource}', ${JSON.stringify(addition, null, 2)
        .split('\n')
        .join('\n    ')})`
    )
    for (const [key, field] of Object.entries(deferred.fields))
      if (fieldColumnType(field) && (field.sequence || (field.required && !field.visibleWhen)))
        lines.push(
          `    await db.raw('ALTER TABLE ?? ALTER COLUMN ?? SET NOT NULL', ${JSON.stringify([
            identifier(resource),
            columnOf(key, field),
          ])})`
        )
  } else lines.push('    // Nothing is deferred any more: the create-migration has every relation.')
  const targets = deferred
    ? deferred.links.map((link) => `${link.field} → ${link.target}`).join(', ')
    : 'none'
  return `import { BaseSchema } from '@adonisjs/lucid/schema'
${lines.length > 1 ? "import { alterResourceTable } from 'adula'\n" : ''}
// Deferred relations of ${resource}, generated by \`node ace adula:resource:snapshot ${resource}\` (#99).
// They link tables created by later create-migrations (${targets}), so they are added
// here, once both tables exist. Rewritten by the snapshot command while pending; immutable
// once it has run.
export default class extends BaseSchema {
  async up() {
${lines.join('\n')}
  }
  async down() {
    throw new Error('Use an expand/contract migration or restore a backup')
  }
}
`
}

/**
 * The resource, fields and composite unique columns a deferred migration adds, if the
 * source is one.
 */
export function deferredAddition(
  source: string
): { resource: string; fields: Record<string, Field>; unique: string[][] } | undefined {
  const resource = DEFERRED.exec(source)?.[1]
  if (!resource) return undefined
  const embedded = DEFERRED_ADDITION.exec(source)?.[1]
  if (!embedded) return { resource, fields: {}, unique: [] }
  try {
    const addition = JSON.parse(embedded) as {
      fields?: Record<string, Field>
      unique?: string[][]
    }
    return { resource, fields: addition.fields ?? {}, unique: addition.unique ?? [] }
  } catch {
    return undefined
  }
}

/**
 * A pending create-migration's snapshot together with what pending deferred migrations add
 * to the same table: the table `migration:run` builds, which the doctor compares with the
 * definition. Unique columns map back to field keys through the merged fields.
 */
export function withDeferred(
  snapshot: ResourceSnapshot,
  additions: readonly NonNullable<ReturnType<typeof deferredAddition>>[]
): ResourceSnapshot {
  const own = additions.filter((addition) => addition.resource === snapshot.name)
  if (!own.length) return snapshot
  const fields = Object.assign({}, snapshot.fields, ...own.map((addition) => addition.fields))
  const keyOf = (column: string) =>
    Object.keys(fields).find((key) => columnOf(key, fields[key]) === column) ??
    (column === 'org_unit_id' ? 'orgUnitId' : column)
  const unique = [
    ...(snapshot.unique ?? []),
    ...own.flatMap((addition) => addition.unique.map((columns) => columns.map(keyOf))),
  ]
  return { ...snapshot, fields, ...(unique.length ? { unique } : {}) }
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
