import { subject } from '@casl/ability'
import type { Knex } from 'knex'
import type {
  Action,
  Field,
  HookContext,
  RecordData,
  Resource,
  SerializedRecord,
} from '../../resource/types.js'
import { columnName, joinTable, scopeParents } from '../../resource/define_resource.js'
import { fieldValue, isMultipleAttachment, TEXT_LIMITS } from '../../resource/values.js'
import { applyVisibility, resourceValidator, TEXT_LIKE } from '../../resource/definition.js'
import {
  isRelativeBound,
  missingDefaults,
  resolveBound,
  type Clock,
} from '../../resource/dynamic.js'
import { uiPreferences } from '../../core/ui_preferences.js'
import { formatDate } from '../../integrations/print_templates.js'
import { currentLanguage, labelText, translate } from '../../languages/catalog.js'
import { buildAbility, inOrgScope, type Actor, type AdulaAbility } from '../../auth/ability.js'
import { accessibleBy, choiceSql } from '../../auth/sql.js'
import { fromRow, serialize, systemInput, writableInput } from '../contracts.js'
import { preload, relatedColumns, withRelatedColumns } from './read.js'
import {
  AdulaError,
  documentLocked,
  fieldError,
  forbiddenField,
  inlineScope,
  invalidDocumentState,
  invalidInline,
  invalidReference,
  missingActor,
  notFound,
  requiredField,
} from '../errors.js'
import { advanceSequence, parseSequence, sequence } from '../../services/settings.js'
import { indexKeyColumn, resourceSchema } from '../../database/schema.js'
import type { FieldChange } from '../../events/record_mutation.js'
import {
  claimAttachment,
  rebindAttachment,
  isAttachmentId,
  releaseAttachment,
} from '../../attachments/attachment_service.js'
import {
  authorizeAction,
  clockOf,
  eligibleUsers,
  fieldLevel,
  find,
  findAny,
  hydrateOne,
  normalizeValues,
  reportRefusedReference,
  requireRecord,
  withLinks,
  type ResourceContext,
  loadRelated,
} from './shared.js'
import {
  audit,
  requireInlineParents,
  requireVersion,
  transition,
  type ParentWrite,
} from './lifecycle.js'

/** Options of ResourceService.systemSave. */
export type SystemSaveOptions = {
  /**
   * The user recorded as the author: created/updated by, activity and events. null is an
   * unattributed update by the system itself (for example a workflow whose triggering
   * event named no user): it runs the validator, hooks and lock, keeps updated_by, and
   * writes no activity entry or domain event because there is no author. Creates need one.
   */
  actorId: number | null
  /** Write inside the module's transaction. */
  trx?: Knex.Transaction
  /** Why module code wrote the record; stored with the activity entry. */
  reason?: string
  /** Optimistic lock: when given, it must match the stored version. */
  version?: number
  /**
   * The person who chose the values, when module code writes a choice made by a user,
   * such as a supervisor reassigning a record. A new value of a user field must then be
   * eligible for them as in a user save; without it, any active member qualifies on
   * unscoped resources.
   */
  chooser?: Actor
  /**
   * Also write a submitted document (docStatus 1), as workflow update steps do. Drafts
   * are always writable; cancelled documents stay locked.
   */
  submitted?: boolean
}

/** What persist() needs to know about a write decided by module code. */
type SystemWrite = {
  reason?: string
  version?: number
  chooser?: Actor
  submitted?: boolean
  unattributed?: boolean
}

/**
 * Transactions of writes that bring records as they were (2.5.0 decision, «نقبل الاستيراد»):
 * an import may keep a belongsTo link outside `choices` (#116) and a date outside `min`/`max`
 * (#115), like module code's systemSave. Users' own saves and amended copies stay checked.
 */
const historicalWrites = new WeakSet<Knex.Transaction>()

/** Marks a transaction whose resource writes import records as they were; see historicalWrites. */
export function keepHistoricalValues(trx: Knex.Transaction) {
  historicalWrites.add(trx)
}

/**
 * Refuses a newly linked target outside a belongsTo field's `choices.where` (#116) with 422
 * on the field. Used for every new link: a create, a changed value and an amended copy.
 */
async function requireChoice(
  trx: Knex.Transaction,
  target: Resource,
  key: string,
  field: Field,
  value: unknown,
  actor: Actor
) {
  if (field.type !== 'belongsTo' || !field.choices || value === null || value === undefined) return
  const where = choiceSql(field.choices.where, target, actor.id)
  const match = await trx(`${target.name} as r`)
    .where('r.id', Number(value))
    .whereRaw(where.text, where.bindings)
    .first('r.id')
  if (!match) throw fieldError(key, 'choice')
}

/**
 * Refuses a date or datetime outside the field's `min`/`max` (#115) with 422 on the field. A
 * static limit holds for every value; a relative one ('today', 'now') only when `changed`
 * (a create, a changed value or an amended copy). Canonical values compare as text. The
 * message shows the limit in the configured calendar and digits, a datetime in the system zone.
 */
async function requireDateLimits(
  trx: Knex.Transaction,
  key: string,
  field: Field,
  value: unknown,
  changed: boolean,
  clock: Clock
) {
  if ((field.type !== 'date' && field.type !== 'datetime') || typeof value !== 'string') return
  for (const side of ['min', 'max'] as const) {
    if (field[side] === undefined || (isRelativeBound(field[side]) && !changed)) continue
    const bound = resolveBound(field, side, clock)!
    if (side === 'min' ? value >= bound : value <= bound) continue
    const preferences = await uiPreferences(trx)
    throw fieldError(key, side === 'min' ? 'date.afterOrEqual' : 'date.beforeOrEqual', {
      expectedValue: formatDate(bound, field.type, {
        calendar: preferences.calendar,
        digits: preferences.digits ?? 'latn',
        timeZone: clock.timeZone,
      }),
    })
  }
}

/** A normalized value as its column binding: JSON columns are bound as JSON text. */
function storedValue(field: Field, value: unknown) {
  return (field.type === 'json' || field.type === 'multiSelect' || isMultipleAttachment(field)) &&
    value !== null
    ? JSON.stringify(value)
    : value
}

/** The attachment ids a field value holds: one id, the ordered ids of a multiple field, or none. */
function attachmentIds(value: unknown): number[] {
  if (Array.isArray(value)) return value.filter(isAttachmentId)
  return isAttachmentId(value) ? [value] : []
}

/**
 * Runs a write and turns constraint violations on the resource's table into catalog
 * errors: a unique violation (PostgreSQL 23505) becomes 409 E_DUPLICATE naming the fields
 * of the violated index, single or composite; a NOT NULL violation (23502), such as a
 * hidden visibleWhen field stored as null in a column created NOT NULL before the rule
 * existed, becomes 422 E_NOT_NULL naming the field (adula:resource:migration relaxes it).
 */
async function constraintViolations<T>(resource: Resource, write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    const failure = error as {
      code?: string
      table?: string
      detail?: string
      column?: string
      constraint?: string
    }
    if (!['23505', '23502'].includes(failure?.code ?? '') || failure.table !== resource.name)
      throw error
    const byColumn = new Map(
      Object.entries(resource.fields).map(([key, field]) => [
        field.column ?? columnName(key),
        field,
      ])
    )
    const label = (column: string) =>
      column === 'org_unit_id'
        ? translate('ui.form.orgUnit', currentLanguage())
        : byColumn.get(column)
          ? labelText(byColumn.get(column)!.label)
          : column
    if (failure.code === '23502')
      throw new AdulaError(
        422,
        'E_NOT_NULL',
        failure.column
          ? translate('errors.E_NOT_NULL.field', currentLanguage(), {
              field: label(failure.column),
            })
          : translate('errors.E_NOT_NULL', currentLanguage())
      )
    // The violated index names the fields; a case-insensitive index (#137) reports its key
    // as lower(code::text), so the detail is only the fallback for indexes made elsewhere.
    const index = resourceSchema(resource).unique.find((entry) => entry.name === failure.constraint)
    const columns =
      index?.columns ??
      (/^Key \((.*?)\)=\(/.exec(failure.detail ?? '')?.[1]?.split(', ') ?? []).map(
        (part) => indexKeyColumn(part).column
      )
    const labels = columns.map(label)
    throw new AdulaError(
      409,
      'E_DUPLICATE',
      labels.length
        ? translate('errors.E_DUPLICATE.fields', currentLanguage(), { fields: labels.join('، ') })
        : translate('errors.E_DUPLICATE', currentLanguage())
    )
  }
}

/**
 * The field keys of `record` whose value differs from the stored one (HookContext.changes);
 * on create, every field given a value. hasMany lines are not values of the record.
 */
function changedKeys(resource: Resource, existing: RecordData | null, record: RecordData) {
  return Object.entries(resource.fields)
    .filter(([key, field]) => {
      if (field.type === 'hasMany' || !(key in record)) return false
      const after = record[key] ?? null
      if (!existing) return after !== null
      return JSON.stringify(existing[key] ?? null) !== JSON.stringify(after)
    })
    .map(([key]) => key)
}

/**
 * Whether a value equals the stored one, both read as stored values (a validator may return
 * another representation of the same value, such as a Date for a stored date string).
 */
function sameStoredValue(field: Field, stored: unknown, value: unknown) {
  try {
    const read = (input: unknown) =>
      input === null || input === undefined ? null : fieldValue(field, input)
    return JSON.stringify(read(stored)) === JSON.stringify(read(value))
  } catch {
    return false
  }
}

/** A sequence value written by module code without the reason that keeping one needs. */
function sequenceWithoutReason(key: string) {
  return new AdulaError(
    422,
    'E_FIELD_NOT_WRITABLE',
    `Field is not writable: ${key} (a sequence field keeps an explicit number only with a systemSave reason)`
  )
}

/**
 * The sequence numbers a system write keeps instead of issuing new ones (#136), such as the
 * number a document carried in a previous system. Each needs the write's `reason`, is a
 * non-empty string that fits the column, and must not be held by another record of the
 * resource, deleted or cancelled ones included, since a number once issued names one
 * document. A number in the sequence's own format (a counter of at most 15 digits) moves
 * its counter past it, so the sequence never issues it again. A transaction advisory lock
 * on the value serializes concurrent writers of the same kept number, and the counter's
 * row lock serializes a kept number with a create issuing the same one.
 */
async function keepSequenceNumbers(
  trx: Knex.Transaction,
  resource: Resource,
  input: RecordData,
  id: number | undefined,
  existing: RecordData,
  system: SystemWrite
) {
  const kept = new Map<string, string>()
  for (const [key, field] of Object.entries(resource.fields)) {
    if (!field.sequence || !(key in input)) continue
    const raw = input[key]
    const value = typeof raw === 'string' ? raw.trim() : raw
    if (id !== undefined && value === existing[key]) continue
    const name = labelText(field.label)
    if (!system.reason?.trim()) throw sequenceWithoutReason(key)
    const limit = TEXT_LIMITS[field.type] ?? 255
    if (typeof value !== 'string' || !value || value.length > limit)
      throw new AdulaError(
        422,
        'E_SEQUENCE_VALUE',
        `${name}: الرقم المحفوظ يجب أن يكون نصًا غير فارغ لا يتجاوز ${limit} حرفًا`
      )
    const column = field.column ?? columnName(key)
    await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
      `adula.sequence:${resource.name}.${column}:${value}`,
    ])
    // The counter moves before the holder check: its row lock waits for any open
    // transaction that issued a number from it, so the check (a new READ COMMITTED
    // statement) sees that record once it commits and answers 409 instead of a second copy.
    const parsed = parseSequence(field.sequence, field.sequenceFormat, value)
    if (parsed) await advanceSequence(trx, parsed.counter, parsed.value)
    const holder = trx(resource.name).where(column, value)
    if (id !== undefined) holder.whereNot('id', id)
    if (await holder.first('id'))
      throw new AdulaError(
        409,
        'E_DUPLICATE',
        translate('errors.E_DUPLICATE.fields', currentLanguage(), { fields: name })
      )
    kept.set(key, value)
  }
  return kept
}

/** Replaces the links of one manyToMany field by difference: removed pairs go, new pairs come. */
async function syncLinks(
  trx: Knex.Transaction,
  resource: Resource,
  key: string,
  ownerId: number,
  before: readonly number[],
  after: readonly number[]
) {
  const field = resource.fields[key]
  if (field.type !== 'manyToMany') return
  const join = joinTable(resource.name, key, field)
  const removed = before.filter((target) => !after.includes(target))
  const added = after.filter((target) => !before.includes(target))
  if (removed.length)
    await trx(join.table).where(join.owner, ownerId).whereIn(join.target, removed).delete()
  if (added.length)
    await trx(join.table).insert(
      added.map((target) => ({ [join.owner]: ownerId, [join.target]: target }))
    )
}

/** A module-code write; see ResourceService.systemSave. */
export async function systemSave(
  ctx: ResourceContext,
  name: string,
  values: RecordData,
  id: number | undefined,
  options: SystemSaveOptions
): Promise<RecordData> {
  const unattributed = options.actorId === null
  if (unattributed) {
    if (id === undefined) throw missingActor('systemSave requires the author user id to create')
    const resource = ctx.registry.get(name)
    // Attachments are claimed for their uploader; without one nothing can be claimed.
    if (Object.keys(values).some((key) => resource.fields[key]?.type === 'attachment'))
      throw missingActor('Attachment writes require the author user id')
  } else if (!Number.isSafeInteger(options.actorId) || Number(options.actorId) <= 0)
    throw missingActor('systemSave requires the author user id')
  const actor: Actor = {
    id: unattributed ? 0 : Number(options.actorId),
    orgPaths: [],
    permissionLevel: 0,
    rules: [],
  }
  return persist(ctx, name, actor, values, id, options.trx, undefined, {
    reason: options.reason,
    version: options.version,
    chooser: options.chooser,
    submitted: options.submitted,
    unattributed,
  })
}

/** Moves records whose scope follows a parent; see ResourceService.rehome. */
export async function rehome(
  ctx: ResourceContext,
  parentName: string,
  parentId: number,
  options: Omit<SystemSaveOptions, 'version'>
): Promise<number> {
  const run = async (trx: Knex.Transaction) => {
    const parent = await findAny(trx, ctx.registry.get(parentName), parentId)
    let moved = 0
    for (const child of ctx.registry.all()) {
      const parents = scopeParents(child)
      const column = (key: string) => child.fields[key].column ?? columnName(key)
      // Only the records this parent decides: the earlier parents of `scope.or` are empty.
      const ids = new Set<number>()
      for (const [index, key] of parents.entries()) {
        const field = child.fields[key]
        if (field.type !== 'belongsTo' || field.resource !== parentName) continue
        const query = trx(child.name)
          .where(column(key), parentId)
          .whereNull('deleted_at')
          .whereNot('org_unit_id', Number(parent.orgUnitId))
        for (const earlier of parents.slice(0, index)) query.whereNull(column(earlier))
        for (const found of await query.pluck('id')) ids.add(Number(found))
      }
      for (const id of [...ids].sort((a, b) => a - b)) {
        await systemSave(ctx, child.name, {}, id, { ...options, trx })
        moved++
      }
    }
    return moved
  }
  return options.trx ? run(options.trx) : ctx.db.transaction(run)
}

/**
 * Creates or updates one record, for a user (save) or for module code (system). Every
 * user write, every inline row and every amended copy goes through here.
 */
export async function persist(
  ctx: ResourceContext,
  name: string,
  actor: Actor,
  input: RecordData,
  id?: number,
  transaction?: Knex.Transaction,
  parentWrite?: ParentWrite,
  system?: SystemWrite
): Promise<SerializedRecord> {
  const { registry } = ctx
  const resource = registry.get(name)
  const action = id === undefined ? 'create' : 'update'
  // System writes carry no role rules; this ability is used only for serialization shape.
  const ability = system
    ? buildAbility([{ action: 'manage', subject: 'all' }], registry.all())
    : authorizeAction(ctx, resource, actor, action)
  const form = system ? systemInput(resource, input) : writableInput(resource, input)
  // A create cannot hold the stored number already, so a missing reason is answered first.
  if (system && id === undefined && !system.reason?.trim())
    for (const key of Object.keys(form))
      if (resource.fields[key]?.sequence) throw sequenceWithoutReason(key)
  const load = (db: Knex, target: Resource, key: number, lock: boolean | 'share' = false) =>
    system ? findAny(db, target, key, lock) : find(db, target, actor, ability, key, lock)
  const check = (target: Resource, act: Action, record: RecordData) => {
    if (!system) requireRecord(ability, actor, target, act, record)
  }
  const validator = resourceValidator(resource)
  // Declared defaults fill the keys a create leaves out, before validation (see Field.default).
  // Function and 'today' defaults are evaluated now, for the user choosing the values (#115).
  const clock = clockOf(ctx)
  const defaults =
    id === undefined ? await missingDefaults(resource, form, system?.chooser ?? actor, clock) : {}
  const formDefaults = Object.fromEntries(
    Object.entries(defaults).filter(([key]) => resource.form.includes(key))
  )
  // A user create is validated before the transaction; an update is validated once the
  // authorized record is loaded, as the merge of stored and submitted values (#131).
  const validated: RecordData =
    system || id !== undefined ? {} : await validator.validate({ ...formDefaults, ...form })
  // The keys the validator saw: a key it returns beyond them was added by the validator.
  let validatedInput: RecordData = { ...formDefaults, ...form }
  const work = async (trx: Knex.Transaction) => {
    /**
     * The linked record of `key`, loaded and authorized for viewing. A link that is missing,
     * deleted or outside what the actor may view is a 422 naming the field (#130); other
     * refusals pass through. The target is locked for share: a concurrent delete of it waits
     * for this write, then counts the new link as a dependent; a target deleted first is not
     * found (#133).
     */
    const linked = async (key: string, target: Resource, linkId: number) => {
      try {
        const record = await load(trx, target, linkId, 'share')
        check(target, 'view', record)
        return record
      } catch (error) {
        if (!(error instanceof AdulaError) || ![403, 404].includes(error.status)) throw error
        if (error.status === 403) reportRefusedReference(ctx, ability, actor, resource, key, target)
        throw invalidReference(key)
      }
    }
    const existing = id === undefined ? {} : await load(trx, resource, id, true)
    if (id !== undefined) {
      check(resource, action, existing)
      if (!system || system.version !== undefined)
        requireVersion(resource, existing, system ? system.version : input.version)
      if (
        resource.submittable &&
        existing.docStatus !== 0 &&
        !(system?.submitted && existing.docStatus === 1)
      )
        throw documentLocked()
    }
    // The validator sees the complete form, so a partial update (a PATCH naming only the
    // changed fields, or a system write) keeps the stored required values (#131).
    const formKeys = resource.form.filter((key) => resource.fields[key].type !== 'hasMany')
    const pick = (record: RecordData) =>
      Object.fromEntries(formKeys.filter((key) => key in record).map((key) => [key, record[key]]))
    if (system)
      Object.assign(
        validated,
        await validator.validate({ ...pick(existing), ...pick(defaults), ...pick(form) }),
        Object.fromEntries(Object.entries(form).filter(([key]) => !formKeys.includes(key)))
      )
    else if (id !== undefined) {
      validatedInput = { ...pick(existing), ...form }
      Object.assign(validated, await validator.validate(validatedInput))
    }
    const candidate: RecordData = {
      ...existing,
      ...defaults,
      ...validated,
      createdBy: existing.createdBy ?? actor.id,
      updatedBy: system?.unattributed ? existing.updatedBy : actor.id,
    }
    if (resource.submittable) candidate.docStatus = existing.docStatus ?? 0
    normalizeValues(resource, candidate)
    applyVisibility(resource, candidate)
    // A person profile describes one person for good (ADR 058 §7).
    if (
      resource.personProfile &&
      id !== undefined &&
      Number(candidate.person) !== Number(existing.person)
    )
      throw new AdulaError(
        422,
        'E_PROFILE_PERSON_FIXED',
        'لا يتغير صاحب الملف بعد إنشائه؛ أنشئ ملفًا للشخص الآخر'
      )
    const locate = async () => {
      if (!resource.scoped) return
      if (resource.scope) {
        // Inherited scope: the parent decides the unit before any authorization (#45). With
        // `or`, the first non-empty parent decides; with none, `fallback: 'root'` (#132).
        const { from } = resource.scope
        const parents = scopeParents(resource)
        const deciding = (record: RecordData) =>
          parents.find((key) => ![undefined, null, ''].includes(record[key] as never))
        const key = deciding(candidate)
        const optional = parents.length > 1 || resource.scope.fallback !== undefined
        // Without a parent the record needs one: a 422 naming `from` (a field error under it
        // when `from` is optional, so the form shows it there).
        const parentRequired = () => (optional ? fieldError(from, 'required') : requiredField(from))
        if (key === undefined && resource.scope.fallback !== 'root') throw parentRequired()
        // Like any belongsTo, an unchanged parent is not re-checked (#130): when it was
        // deleted or moved out of the writer's scope, the record keeps its unit. A parent
        // that newly decides the unit, even one already linked, is checked.
        const unchanged =
          id !== undefined &&
          key === deciding(existing) &&
          (key === undefined || Number(candidate[key]) === Number(existing[key]))
        if (key === undefined) {
          // No parent: the single root unit, when the writer's scope reaches it.
          const roots = await trx('org_units').whereNull('parent_id').limit(2).select('id', 'path')
          const root = roots.length === 1 ? roots[0] : undefined
          if (root && (system || inOrgScope(String(root.path), actor.orgPaths)))
            candidate.orgUnitId = root.id
          else if (unchanged) candidate.orgUnitId = existing.orgUnitId
          else if (root) throw parentRequired()
          else
            throw new AdulaError(
              422,
              'E_SCOPE_ROOT',
              roots.length
                ? 'يوجد أكثر من وحدة جذر في الهيكل التنظيمي، لذلك يحتاج السجل إلى سجل أب يحدد وحدته'
                : 'لا توجد وحدة جذر في الهيكل التنظيمي، لذلك يحتاج السجل إلى سجل أب يحدد وحدته'
            )
        } else {
          const field = resource.fields[key]
          const parentId = Number(candidate[key])
          if (field.type !== 'belongsTo' || !Number.isSafeInteger(parentId) || parentId <= 0)
            throw optional ? invalidReference(key) : requiredField(key)
          const parentResource = registry.get(field.resource)
          let parent: RecordData | undefined
          try {
            parent = await load(trx, parentResource, parentId)
            check(parentResource, 'view', parent)
          } catch (error) {
            if (!(error instanceof AdulaError) || ![403, 404].includes(error.status)) throw error
            // An unchanged parent keeps the record's unit whether it is now missing, out of
            // scope or hidden, so the three cannot be told apart (#130, #234).
            if (!unchanged) {
              // A new parent the writer may not view is refused like a missing one, with the
              // same 422 (#234); the administrator receives the missing rule (#140).
              if (error.status === 403)
                reportRefusedReference(ctx, ability, actor, resource, key, parentResource)
              throw invalidReference(key)
            }
            parent = undefined
          }
          candidate.orgUnitId = parent ? parent.orgUnitId : existing.orgUnitId
        }
      } else if (!system || 'orgUnitId' in input || id === undefined) {
        candidate.orgUnitId = input.orgUnitId ?? existing.orgUnitId
        // A user write without a unit, or with a new unit that does not exist or lies outside
        // the actor's scope, is a 422 naming orgUnitId (#130, #132). System writes keep
        // their 422 E_ORG_UNIT.
        if (!system && [undefined, null, ''].includes(candidate.orgUnitId as never))
          throw fieldError('orgUnitId', 'orgUnitRequired')
      }
      const unit = await trx('org_units')
        .where('id', Number(candidate.orgUnitId) || -1)
        .first('path', 'type')
      if (system && !unit) throw new AdulaError(422, 'E_ORG_UNIT', 'الوحدة التنظيمية غير موجودة')
      const profile = resource.orgUnitProfile
      // A unit profile describes one unit for good (ADR 057 §2): the unit is chosen on
      // create and never changes, and it must be one of the profile's unit types.
      if (profile && id !== undefined && Number(candidate.orgUnitId) !== Number(existing.orgUnitId))
        throw new AdulaError(
          422,
          'E_PROFILE_UNIT_FIXED',
          'لا تتغير وحدة الملف بعد إنشائه؛ أنشئ ملفًا للوحدة الأخرى'
        )
      if (
        !system &&
        !resource.scope &&
        (id === undefined || Number(candidate.orgUnitId) !== Number(existing.orgUnitId)) &&
        (!unit || !inOrgScope(unit.path, actor.orgPaths))
      )
        throw fieldError('orgUnitId', 'orgUnitUnavailable')
      // After the scope check, so a unit outside the actor's scope never reveals its type.
      if (profile?.types && id === undefined && unit && !profile.types.includes(unit.type))
        throw new AdulaError(422, 'E_PROFILE_TYPE', 'هذا الملف لا يُنشأ لوحدة من هذا النوع')
      candidate.orgPath = unit?.path
    }
    await locate()
    // Relation conditions (`'plan.user'`) read the record the candidate now links to.
    await loadRelated(trx, resource, [candidate], ability)
    check(resource, action, candidate)
    // Validators may add fields (defaults, transforms); those are written too, so check them.
    const written = new Set(
      system
        ? []
        : [
            ...Object.keys(form),
            // A declared default is the definition's choice, not the actor's write; a stored
            // value merged into a partial update is not the actor's write either while it is
            // stored unchanged (#131). One a validator derives anew is written, so checked.
            ...Object.keys(validated).filter(
              (key) =>
                key in resource.fields &&
                (id === undefined ||
                  !(key in validatedInput) ||
                  !sameStoredValue(resource.fields[key], existing[key], validated[key])) &&
                !(
                  key in defaults &&
                  !(key in form) &&
                  JSON.stringify(validated[key]) === JSON.stringify(defaults[key])
                )
            ),
          ]
    )
    for (const key of written) {
      const field = resource.fields[key]
      if (
        !ability.can(action, subject(name, candidate), key) ||
        (id !== undefined && !ability.can(action, subject(name, existing), key)) ||
        actor.permissionLevel < fieldLevel(resource, key)
      )
        throw forbiddenField(`Field is forbidden: ${key}`)
      if (field.sequence)
        throw new AdulaError(422, 'E_SEQUENCE_READONLY', 'Sequence fields are generated')
    }
    const keptNumbers = system
      ? await keepSequenceNumbers(trx, resource, form, id, existing, system)
      : new Map<string, string>()
    for (const [key, field] of Object.entries(resource.fields))
      if (keptNumbers.has(key)) candidate[key] = keptNumbers.get(key)
      else if (field.sequence && id === undefined)
        candidate[key] = await sequence(trx, field.sequence, {
          format: field.sequenceFormat,
          timeZone: ctx.timeZone,
        })
    const hookContext = (record: RecordData): HookContext => ({
      trx,
      userId: actor.id,
      action,
      existing: id === undefined ? null : { ...existing },
      changes: changedKeys(resource, id === undefined ? null : existing, record),
      system: Boolean(system),
      ...(system?.reason === undefined ? {} : { reason: system.reason }),
    })
    await resource.hooks?.beforeSave?.(candidate, hookContext(candidate))
    normalizeValues(resource, candidate)
    // A hook may relink the record: relation conditions follow the record it chose.
    await loadRelated(trx, resource, [candidate], ability)
    // Hidden fields store null whatever the input or a hook supplied (Field.visibleWhen).
    // A field the actor may not write keeps its stored value instead: changing the
    // controlling field must not wipe values (or links) the actor cannot write.
    const hidden = applyVisibility(resource, candidate, {
      existing: id === undefined ? undefined : existing,
      writable: (key) =>
        Boolean(system) ||
        (ability.can(action, subject(name, candidate), key) &&
          ability.can(action, subject(name, existing), key) &&
          actor.permissionLevel >= fieldLevel(resource, key)),
    })
    // Visibility may restore a stored link: relation conditions follow the final one.
    await loadRelated(trx, resource, [candidate], ability)
    // A hook may change the parent of an inherited scope; the unit follows it.
    if (resource.scope) await locate()
    // A hook may also move the record: later checks use the unit it chose.
    if (resource.scoped) {
      const unit = await trx('org_units')
        .where('id', Number(candidate.orgUnitId) || -1)
        .first('path')
      candidate.orgPath = unit?.path
    }
    for (const [key, field] of Object.entries(resource.fields)) {
      if (
        field.required &&
        field.type !== 'hasMany' &&
        !hidden.has(key) &&
        (candidate[key] === null ||
          candidate[key] === undefined ||
          ((['multiSelect', 'manyToMany'].includes(field.type) || isMultipleAttachment(field)) &&
            Array.isArray(candidate[key]) &&
            (candidate[key] as unknown[]).length === 0) ||
          // Whatever a validator or hook returned, a blank required text is missing.
          (TEXT_LIKE.includes(field.type) &&
            typeof candidate[key] === 'string' &&
            !(candidate[key] as string).trim()))
      )
        throw requiredField(key)
      // A link is checked when it is made or changed, like manyToMany links below (ADR 045):
      // an unchanged value never blocks an edit after its target was deleted or moved out
      // of the writer's scope (#130). The comparison runs after the hooks, so a link a hook
      // changes is checked too.
      if (
        field.type === 'belongsTo' &&
        candidate[key] !== null &&
        candidate[key] !== undefined &&
        (id === undefined || Number(candidate[key]) !== Number(existing[key]))
      ) {
        const related = registry.get(field.resource)
        await linked(key, related, Number(candidate[key]))
        // A target a user newly chooses must also match the field's choices (#116). Module
        // code and imports may keep historical links (owner decision, 2.5.0).
        if (!system && !historicalWrites.has(trx))
          await requireChoice(trx, related, key, field, candidate[key], actor)
      }
      // Every newly linked record must be viewable, like a belongsTo value; links kept
      // unchanged are not re-checked, so an edit never fails on a record moved out of scope.
      // One query for all of them: the live targets the actor may view (scope and rules
      // as SQL); any target missing from the count is a 422 naming the field, like an
      // unviewable belongsTo (#130).
      if (field.type === 'manyToMany' && Array.isArray(candidate[key])) {
        const related = registry.get(field.resource)
        const before = new Set(Array.isArray(existing[key]) ? (existing[key] as number[]) : [])
        const added = [...new Set(candidate[key] as number[])].filter(
          (target) => !before.has(target)
        )
        if (added.length) {
          const targets = trx(`${related.name} as r`)
            .whereNull('r.deleted_at')
            .whereIn('r.id', added)
          if (!system) accessibleBy(targets, ability, actor, 'view', related)
          const [{ count }] = await targets.count({ count: 'r.id' })
          if (Number(count) !== added.length) throw invalidReference(key)
        }
      }
      // A new or changed unit value must exist, have an allowed type and, for a user write,
      // lie in the actor's organization scope (ADR 057 §4). The shared lock keeps the unit's
      // type from changing before the transaction ends; module code (systemSave) may name a
      // unit outside any scope, never one of another type.
      if (
        field.type === 'orgUnit' &&
        candidate[key] !== null &&
        candidate[key] !== undefined &&
        (id === undefined || Number(candidate[key]) !== Number(existing[key]))
      ) {
        const unit = await trx('org_units')
          .where('id', Number(candidate[key]))
          .forShare()
          .first('path', 'type')
        if (
          !unit ||
          (field.types && !field.types.includes(String(unit.type))) ||
          (!system && !inOrgScope(unit.path, actor.orgPaths))
        )
          throw new AdulaError(
            422,
            'E_ORG_UNIT_VALUE',
            `${key}: اختر وحدة تنظيمية من نطاقك ومن الأنواع التي يقبلها الحقل`
          )
      }
      // A new user, or a record moved by a user to another unit, needs an eligible user.
      // An unchanged value never blocks other edits, even after the account is disabled.
      if (
        field.type === 'user' &&
        candidate[key] !== null &&
        candidate[key] !== undefined &&
        (Number(candidate[key]) !== Number(existing[key]) ||
          (!system &&
            resource.scoped &&
            Number(candidate.orgUnitId) !== Number(existing.orgUnitId)))
      ) {
        const eligible = await eligibleUsers(
          trx,
          resource.scoped ? String(candidate.orgPath ?? '') || null : null,
          system ? (system.chooser ?? null) : actor
        )
          .where('u.id', Number(candidate[key]))
          .first('u.id')
        if (!eligible || (resource.scoped && !candidate.orgPath))
          throw new AdulaError(
            422,
            'E_USER_FIELD',
            `${key}: اختر مستخدماً نشطاً من الوحدة التنظيمية للسجل أو الوحدات الأعلى منها`
          )
      }
      // Date limits (#115): a relative one only on a create or a changed value, so a record
      // dated yesterday under `min: 'today'` stays editable. Module code and imports bring
      // dates as they were (2.5.0 decision).
      if (!system && !historicalWrites.has(trx))
        await requireDateLimits(
          trx,
          key,
          field,
          candidate[key],
          id === undefined || candidate[key] !== existing[key],
          clock
        )
      // Shared lock: a value disabled or deleted by an administrator in a concurrent transaction
      // cannot be stored after the check (LookupsAdmin refuses while a stored record uses it).
      if (field.type === 'lookup' && candidate[key] !== null && candidate[key] !== undefined) {
        if (
          !(await trx('lookups')
            .where({ group: field.group, key: candidate[key], active: true })
            .forShare()
            .first())
        )
          throw new AdulaError(422, 'E_LOOKUP', `Invalid lookup: ${key}`)
      }
      // Each newly added file is claimed by its uploader; a new record's files are verified
      // here and bound once its id exists. Files the record already holds follow it to a new
      // unit without the uploader check, so files from several uploaders never block a move.
      if (field.type === 'attachment') {
        const before = new Set(attachmentIds(existing[key]))
        const moved =
          id !== undefined &&
          resource.scoped &&
          Number(candidate.orgUnitId) !== Number(existing.orgUnitId)
        const kept = key in candidate ? attachmentIds(candidate[key]) : [...before]
        for (const attachmentId of kept)
          if (!before.has(attachmentId))
            await claimAttachment(trx, {
              attachmentId,
              actor,
              resource: name,
              field: key,
              recordId: id,
              orgUnitId: resource.scoped ? Number(candidate.orgUnitId) : null,
              scoped: resource.scoped,
            })
          else if (moved)
            await rebindAttachment(trx, {
              attachmentId,
              resource: name,
              field: key,
              recordId: id,
              orgUnitId: Number(candidate.orgUnitId),
            })
      }
    }
    // Hooks may calculate fields, but may never move a record past authorization.
    check(resource, action, candidate)
    await requireInlineParents(
      ctx,
      trx,
      resource,
      actor,
      candidate,
      existing,
      parentWrite,
      Boolean(system)
    )
    if (
      id !== undefined &&
      resource.scoped &&
      Number(candidate.orgUnitId) !== Number(existing.orgUnitId)
    ) {
      for (const field of Object.values(resource.fields)) {
        if (field.type !== 'hasMany' || !field.inline) continue
        const child = registry.get(field.resource)
        if (
          await trx(child.name)
            .where(child.fields[field.foreignKey].column ?? columnName(field.foreignKey), id)
            .whereNull('deleted_at')
            .first('id')
        )
          throw inlineScope('Cannot change organization while inline rows exist')
      }
    }
    const values: RecordData = { updated_at: trx.fn.now() }
    if (!system?.unattributed) values.updated_by = actor.id
    if (id === undefined) values.created_by = actor.id
    if (resource.scoped) values.org_unit_id = candidate.orgUnitId
    if (resource.version) values.version = id === undefined ? 1 : Number(existing.version) + 1
    for (const [key, field] of Object.entries(resource.fields)) {
      if (field.type !== 'hasMany' && field.type !== 'manyToMany' && key in candidate)
        values[field.column ?? columnName(key)] = storedValue(field, candidate[key])
    }
    const [row] = await constraintViolations(resource, () =>
      id === undefined
        ? trx(name).insert(values).returning('*')
        : trx(name).where({ id }).update(values).returning('*')
    )
    const saved: RecordData = { ...fromRow(row, resource), orgPath: candidate.orgPath }
    await loadRelated(trx, resource, [saved], ability)
    for (const [key, field] of Object.entries(resource.fields)) {
      if (field.type !== 'manyToMany') continue
      const before = Array.isArray(existing[key]) ? (existing[key] as number[]) : []
      const after = key in candidate ? ((candidate[key] as number[] | null) ?? []) : before
      await syncLinks(trx, resource, key, Number(row.id), before, after)
      saved[key] = after
    }
    for (const [key, field] of Object.entries(resource.fields)) {
      if (field.type !== 'attachment' || !(key in candidate)) continue
      const next = attachmentIds(candidate[key])
      if (id === undefined)
        for (const attachmentId of next)
          await claimAttachment(trx, {
            attachmentId,
            actor,
            resource: name,
            field: key,
            recordId: Number(row.id),
            orgUnitId: resource.scoped ? Number(candidate.orgUnitId) : null,
            scoped: resource.scoped,
          })
      // A removed file is released; reordering only rewrites the column.
      for (const previous of attachmentIds(existing[key]))
        if (!next.includes(previous)) await releaseAttachment(trx, previous)
    }
    const inline = await writeInlineRows(
      ctx,
      trx,
      resource,
      actor,
      form,
      id,
      row,
      candidate,
      action
    )
    const changes: FieldChange[] = []
    if (id !== undefined)
      for (const key of Object.keys(resource.fields)) {
        if (resource.fields[key].type === 'hasMany' || !(key in saved)) continue
        const before = existing[key] ?? null
        const after = saved[key] ?? null
        if (JSON.stringify(before) !== JSON.stringify(after))
          changes.push({ field: key, before, after })
      }
    // An inline row tells its parent's write whether it changed anything.
    if (parentWrite && (id === undefined || changes.length)) parentWrite.changed = true
    // A create names the submitted keys; an update names what changed (the field history
    // holds the values) and the inline line groups whose rows were written, never every
    // submitted key.
    const fields =
      id === undefined ? Object.keys(form) : [...changes.map(({ field }) => field), ...inline]
    if (!system?.unattributed)
      await audit(ctx, trx, resource, actor, action, saved, fields, changes, system)
    await resource.hooks?.afterSave?.(saved, hookContext(saved))
    if (system) return (await hydrateOne(trx, resource, saved, ctx.attachments)) as SerializedRecord
    return respond(ctx, trx, resource, saved, ability, actor)
  }
  return transaction ? work(transaction) : ctx.db.transaction(work)
}

/**
 * Creates, updates and deletes the inline rows submitted with a parent write. Each row
 * is authorized and written through persist() (or transition() for deletions). Returns
 * the hasMany keys whose rows were created, changed or deleted.
 */
async function writeInlineRows(
  ctx: ResourceContext,
  trx: Knex.Transaction,
  resource: Resource,
  actor: Actor,
  form: RecordData,
  id: number | undefined,
  row: RecordData,
  candidate: RecordData,
  action: 'create' | 'update'
): Promise<string[]> {
  const name = resource.name
  const written: string[] = []
  for (const [key, field] of Object.entries(resource.fields)) {
    if (field.type !== 'hasMany' || !(key in form)) continue
    if (!field.inline || !Array.isArray(form[key]) || (form[key] as unknown[]).length > 100)
      throw invalidInline('Invalid inline rows (maximum 100)')
    const childResource = ctx.registry.get(field.resource)
    const seen = new Set<number>()
    for (const child of form[key] as RecordData[]) {
      if (!child || typeof child !== 'object' || Array.isArray(child))
        throw invalidInline('Inline rows must be objects')
      const { id: childId, _delete: remove, ...data } = child
      // Inline rows are not offered manyToMany fields (editor.ts); a submitted value is
      // ignored so a row saved without its links never clears them.
      for (const [childKey, childField] of Object.entries(childResource.fields))
        if (childField.type === 'manyToMany') delete data[childKey]
      if (remove !== undefined && typeof remove !== 'boolean')
        throw invalidInline('Invalid deletion marker')
      if (childId !== undefined) {
        if (
          id === undefined ||
          !Number.isSafeInteger(childId) ||
          Number(childId) <= 0 ||
          seen.has(Number(childId))
        )
          throw invalidInline('Invalid or repeated inline record identifier')
        seen.add(Number(childId))
        const childAbility = authorizeAction(
          ctx,
          childResource,
          actor,
          remove ? 'delete' : 'update'
        )
        const owned = await find(trx, childResource, actor, childAbility, Number(childId), true)
        if (Number(owned[field.foreignKey]) !== Number(row.id)) throw notFound()
      }
      if (remove) {
        if (childId === undefined)
          throw invalidInline('Deleting an inline row requires its identifier')
        await transition(ctx, field.resource, Number(childId), actor, 'delete', data.version, trx)
        if (!written.includes(key)) written.push(key)
        continue
      }
      const parent: ParentWrite = { name, id: Number(row.id), action }
      await persist(
        ctx,
        field.resource,
        actor,
        {
          ...data,
          [field.foreignKey]: row.id,
          ...(childResource.scoped && !childResource.scope
            ? { orgUnitId: candidate.orgUnitId }
            : {}),
        },
        childId === undefined ? undefined : Number(childId),
        trx,
        parent
      )
      if (parent.changed && !written.includes(key)) written.push(key)
    }
  }
  return written
}

/**
 * Amend-by-copy: a cancelled document is copied into a new draft that points to
 * it through amended_from_id, together with its inline lines. The original stays
 * cancelled and unchanged; sequence fields receive new numbers.
 */
export async function amend(
  ctx: ResourceContext,
  name: string,
  id: number,
  actor: Actor,
  transaction?: Knex.Transaction
) {
  const resource = ctx.registry.get(name)
  if (!resource.submittable) throw invalidDocumentState('Only submittable documents can be amended')
  const ability = authorizeAction(ctx, resource, actor, 'amend')
  const work = async (trx: Knex.Transaction) => {
    const source = await find(trx, resource, actor, ability, id, true)
    requireRecord(ability, actor, resource, 'amend', source)
    if (source.docStatus !== 2)
      throw invalidDocumentState('Only cancelled documents can be amended')
    const existing = await trx(name)
      .where('amended_from_id', id)
      .whereNull('deleted_at')
      .first('id')
    if (existing)
      throw new AdulaError(409, 'E_ALREADY_AMENDED', 'تم تعديل هذا المستند بالنسخ من قبل')
    const values: RecordData = {
      created_by: actor.id,
      updated_by: actor.id,
      doc_status: 0,
      amended_from_id: id,
    }
    if (resource.scoped) values.org_unit_id = source.orgUnitId
    if (resource.version) values.version = 1
    const copied: string[] = []
    for (const [key, field] of Object.entries(resource.fields)) {
      if (field.type === 'hasMany' || field.type === 'manyToMany' || !(key in source)) continue
      // The new draft is not cancelled: the cancel reason stays with the original (#135).
      if (key === resource.cancel?.reasonField) continue
      const column = field.column ?? columnName(key)
      if (field.sequence)
        values[column] = await sequence(trx, field.sequence, {
          format: field.sequenceFormat,
          timeZone: ctx.timeZone,
        })
      else if (field.type === 'attachment') continue
      else {
        // The copy is a new record: its links must still be valid choices (#116). A target
        // that no longer matches is refused rather than dropped, as for any new record.
        if (field.type === 'belongsTo')
          await requireChoice(trx, ctx.registry.get(field.resource), key, field, source[key], actor)
        // The copy is a new record: its dates must satisfy the limits as of today (#115).
        await requireDateLimits(trx, key, field, source[key], true, clockOf(ctx))
        values[column] = storedValue(field, source[key])
        copied.push(key)
      }
    }
    const [row] = await constraintViolations(resource, () =>
      trx(name).insert(values).returning('*')
    )
    const saved: RecordData = { ...fromRow(row, resource), orgPath: source.orgPath }
    await loadRelated(trx, resource, [saved], ability)
    // The copy links the same records as the cancelled original.
    for (const [key, field] of Object.entries(resource.fields)) {
      if (field.type !== 'manyToMany' || !Array.isArray(source[key])) continue
      await syncLinks(trx, resource, key, Number(row.id), [], source[key] as number[])
      saved[key] = source[key]
      copied.push(key)
    }
    for (const [lineKey, field] of Object.entries(resource.fields)) {
      if (field.type !== 'hasMany' || !field.inline) continue
      const child = ctx.registry.get(field.resource)
      const foreign = child.fields[field.foreignKey].column ?? columnName(field.foreignKey)
      const lines = await trx(child.name).where(foreign, id).whereNull('deleted_at').orderBy('id')
      if (!lines.length) continue
      if (
        !ability.can('amend', subject(name, source), lineKey) ||
        actor.permissionLevel < fieldLevel(resource, lineKey)
      )
        throw forbiddenField('ليس لديك صلاحية تعديل البنود')
      // Copies are new child records: they go through persist(), so the actor needs
      // create on the child resource and its field rules, validator and hooks apply.
      const childAbility = authorizeAction(ctx, child, actor, 'create')
      // With their manyToMany links, so the copied lines link the same records.
      const storedLines = await withLinks(
        trx,
        child,
        lines.map((line) => fromRow(line, child))
      )
      for (const stored of storedLines) {
        const data: RecordData = {}
        for (const key of child.form) {
          const childField = child.fields[key]
          if (
            key === field.foreignKey ||
            !(key in stored) ||
            childField.type === 'hasMany' ||
            childField.type === 'attachment' ||
            childField.sequence ||
            // Values the actor could not have entered are not carried into the copy.
            !childAbility.can('create', child.name, key) ||
            actor.permissionLevel < fieldLevel(child, key)
          )
            continue
          data[key] = stored[key]
        }
        await persist(
          ctx,
          child.name,
          actor,
          {
            ...data,
            [field.foreignKey]: row.id,
            ...(child.scoped && !child.scope ? { orgUnitId: saved.orgUnitId } : {}),
          },
          undefined,
          trx,
          { name, id: Number(row.id), action: 'amend' }
        )
      }
    }
    await audit(ctx, trx, resource, actor, 'amend', saved, copied)
    return respond(ctx, trx, resource, saved, ability, actor)
  }
  return transaction ? work(transaction) : ctx.db.transaction(work)
}

/**
 * The written record as the writer may read it, with the related columns (ADR 062) a
 * show of the same record carries, read through the writer's own view rules.
 */
async function respond(
  ctx: ResourceContext,
  trx: Knex.Transaction,
  resource: Resource,
  saved: RecordData,
  ability: AdulaAbility,
  actor: Actor
) {
  const record = await hydrateOne(trx, resource, saved, ctx.attachments)
  const row = serialize(resource, record, ability, actor)
  if (!relatedColumns(resource).length) return row
  const linked = await preload({ ...ctx, db: trx }, resource, [record], actor)
  return withRelatedColumns(resource, [row], linked)[0]
}
