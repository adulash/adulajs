import { subject } from '@casl/ability'
import type { JsonValue, RecordData, SerializedRecord } from '../../resource/types.js'
import { fieldDefault, resolveBound, wireField, type Clock } from '../../resource/dynamic.js'
import { columnName } from '../../resource/define_resource.js'
import { inOrgScope, type Actor } from '../../auth/ability.js'
import { accessibleBy } from '../../auth/sql.js'
import { fromRow, serialize } from '../contracts.js'
import { AdulaError, documentLocked, forbiddenField, invalidCursor } from '../errors.js'
import { attachmentLimit, fieldValue } from '../../resource/values.js'
import type { Field } from '../../resource/types.js'
import { escapeLike } from '../../core/like.js'
import { avatarUrlFor, avatarVersionColumn } from '../../core/user_avatars.js'
import { labelText } from '../../languages/catalog.js'
import type { ResourceField } from '../presentation.js'
import {
  authorizeAction,
  columns,
  eligibleUsers,
  clockOf,
  fieldLevel,
  find,
  hydrate,
  hydrateOne,
  requireRecord,
  type ResourceContext,
  loadRelated,
} from './shared.js'
import { describe, show, titler } from './read.js'
import { list } from './query.js'

/** A unit's code, read even before the kit migration that adds the column (ADR 057 §3). */
const UNIT_CODE = "to_jsonb(org_units) ->> 'code' AS code"

/** Options of relationOptions(). */
export type RelationOptionsRequest = {
  id?: number
  search?: string
  cursor?: string
  /** User fields: the organization unit chosen in the form. */
  orgUnitId?: number
  /** User fields: choices for a list filter instead of a form. */
  purpose?: 'form' | 'filter'
}

/** Whether an error only means the actor cannot open a related record. */
const unreachable = (error: unknown) =>
  error instanceof AdulaError && [403, 404].includes(error.status)

/** The form description for create (no id) or update; see ResourceService.editor. */
export async function editor(
  ctx: ResourceContext,
  name: string,
  actor: Actor,
  id?: number,
  request: { defaults?: Record<string, unknown> } = {}
) {
  const { db, registry } = ctx
  const resource = registry.get(name)
  const action = id === undefined ? 'create' : 'update'
  const ability = authorizeAction(ctx, resource, actor, action)
  const record = id === undefined ? undefined : await find(db, resource, actor, ability, id)
  if (record) {
    requireRecord(ability, actor, resource, action, record)
    if (resource.submittable && record.docStatus !== 0) throw documentLocked()
  }
  const clock = clockOf(ctx)
  const fields = resource.form
    .filter((key) => {
      const field = resource.fields[key]
      return (
        !field.sequence &&
        actor.permissionLevel >= fieldLevel(resource, key) &&
        ability.can(action, record ? subject(name, record) : name, key)
      )
    })
    .map((key) => editorField(key, resource.fields[key], clock))
  // User choices also carry the person's picture (null without one, ADR 050).
  const options: Record<string, { value: string; label: string; avatarUrl?: string | null }[]> = {}
  const relationSearch: Record<string, boolean> = {}
  const onlyChoice = new Map<string, number>()
  const inline: Record<
    string,
    {
      rows: SerializedRecord[]
      hasMore: boolean
      canCreate: boolean
      permissions: Record<string, { update: boolean; delete: boolean }>
      fields: ResourceField[]
      createFields: string[]
      updateFields: Record<string, string[]>
    }
  > = {}
  for (const field of fields) {
    if (field.type === 'hasMany' && field.inline) {
      const child = registry.get(field.resource)
      const rows: RecordData[] =
        record && ability.can('view', child.name)
          ? await accessibleBy(
              db(`${child.name} as r`).whereNull('r.deleted_at'),
              ability,
              actor,
              'view',
              child
            )
              .where(
                `r.${child.fields[field.foreignKey].column ?? columnName(field.foreignKey)}`,
                id
              )
              .select([
                ...columns(child, ability),
                ...(child.scoped ? ['ou.path as org_path'] : []),
              ])
              .orderBy('r.id')
              .limit(101)
          : []
      const records = await loadRelated(
        db,
        child,
        rows.slice(0, 100).map((row) => fromRow(row, child)),
        ability
      )
      const hydratedRows = await hydrate(db, child, records, ctx.attachments)
      // Inline rows do not edit many-to-many links: rows load without them, and an
      // inline payload's manyToMany keys are ignored (write.ts writeInlineRows).
      const childFields = child.form.filter(
        (key) =>
          key !== field.foreignKey &&
          child.fields[key].type !== 'manyToMany' &&
          !child.fields[key].sequence &&
          actor.permissionLevel >= fieldLevel(child, key)
      )
      inline[field.key] = {
        fields: childFields.map((key) => editorField(key, child.fields[key], clock)),
        createFields: childFields.filter((key) => ability.can('create', child.name, key)),
        updateFields: Object.fromEntries(
          records.map((row) => [
            String(row.id),
            childFields.filter((key) => ability.can('update', subject(child.name, row), key)),
          ])
        ),
        rows: hydratedRows.map((row) => serialize(child, row, ability, actor)),
        hasMore: rows.length > 100,
        canCreate: child.actions.includes('create') && ability.can('create', child.name),
        permissions: Object.fromEntries(
          records.map((row) => [
            String(row.id),
            {
              update:
                child.actions.includes('update') && ability.can('update', subject(child.name, row)),
              delete:
                child.actions.includes('delete') && ability.can('delete', subject(child.name, row)),
            },
          ])
        ),
      }
    }
    if (field.type === 'lookup') {
      const lookups = await db('lookups')
        .where({ group: field.group, active: true })
        .orderBy('id')
        .select('key', 'label_ar')
      options[field.key] = lookups.map((row) => ({ value: row.key, label: row.label_ar }))
    } else if (field.type === 'enum' || field.type === 'multiSelect') {
      options[field.key] = field.options.map((option) => ({
        value: option.value,
        label: labelText(option.label),
      }))
    } else if (field.type === 'belongsTo' || field.type === 'manyToMany') {
      const target = registry.get(field.resource)
      if (ability.can('view', target.name)) {
        relationSearch[field.key] = describe(ctx, target.name, actor).searchable
        // Choices are the viewable targets the field may newly link (#116).
        const page = await list(
          ctx,
          target.name,
          actor,
          { limit: 50, estimate: false },
          field.type === 'belongsTo' ? field.choices?.where : undefined
        )
        const title = await titler(ctx, target)
        options[field.key] = page.data.map((row) => ({
          value: String(row.id),
          label: title(row) ?? `#${row.id}`,
        }))
        if (
          field.type === 'belongsTo' &&
          field.required &&
          page.data.length === 1 &&
          page.meta.nextCursor === null
        )
          onlyChoice.set(field.key, Number(page.data[0].id))
        const value = record?.[field.key]
        // Current values outside the first page keep a labelled choice when still viewable,
        // also a target that no longer matches the field's choices (the record keeps it).
        for (const selected of Array.isArray(value) ? value : [value]) {
          if (
            selected === null ||
            selected === undefined ||
            options[field.key].some((option) => option.value === String(selected))
          )
            continue
          try {
            const current = await show(ctx, target.name, Number(selected), actor)
            options[field.key].push({
              value: String(current.data.id),
              label: title(current.data) ?? `#${current.data.id}`,
            })
          } catch (error) {
            if (!unreachable(error)) throw error
          }
        }
      } else options[field.key] = []
    } else if (field.type === 'orgUnit') {
      // Choices load from relationOptions; the current unit keeps a labelled choice.
      relationSearch[field.key] = true
      options[field.key] = []
      const selected = record?.[field.key]
      if (selected !== null && selected !== undefined) {
        const current = await db('org_units as u')
          .where('u.id', Number(selected))
          .first('u.id', 'u.name', db.raw("to_jsonb(u) ->> 'code' AS code"), db.raw(UNIT_ANCESTORS))
        if (current) options[field.key].push(unitChoice(current))
      }
    } else if (field.type === 'user') {
      // Choices depend on the unit chosen in the form; they load from relationOptions.
      relationSearch[field.key] = true
      options[field.key] = []
      const selected = record?.[field.key]
      if (selected !== null && selected !== undefined) {
        const current = await db('users as u')
          .where('u.id', Number(selected))
          .first('u.id', 'u.full_name', avatarVersionColumn(db, 'u.id'))
        if (current)
          options[field.key].push({
            value: String(current.id),
            label: String(current.full_name || `#${current.id}`),
            avatarUrl: avatarUrlFor(current.id, current.avatar_version),
          })
      }
    }
  }
  const units =
    resource.scoped && !resource.scope
      ? await db('org_units')
          .where((query) => {
            if (!actor.orgPaths.length) query.whereRaw('FALSE')
            for (const path of actor.orgPaths) query.orWhereRaw('path <@ ?::ltree', [path])
          })
          // A unit profile offers only the unit types it admits (ADR 057 §2).
          .where((query) => {
            const types = resource.orgUnitProfile?.types
            if (types) query.whereIn('type', [...types])
          })
          .orderBy('path')
          .limit(100)
          .select('id', 'name', db.raw(UNIT_CODE))
      : []
  if (record?.orgUnitId && !units.some((unit) => Number(unit.id) === Number(record.orgUnitId))) {
    const current = await db('org_units')
      .where('id', Number(record.orgUnitId))
      .first('id', 'name', db.raw(UNIT_CODE))
    if (current) units.push(current)
  }
  const defaults: SerializedRecord = {}
  // Declared field defaults prefill a create form; requested defaults below override them.
  // Function and 'today' defaults are evaluated for this actor now (#115).
  if (id === undefined)
    for (const field of fields) {
      const value = await fieldDefault(
        resource.fields[field.key],
        actor,
        clock,
        `${resource.name}.${field.key}`
      )
      if (value !== undefined && value !== null) defaults[field.key] = value as JsonValue
    }
  const requested = request.defaults
  if (id === undefined && requested && typeof requested === 'object')
    for (const field of fields) {
      const raw = Object.hasOwn(requested, field.key) ? requested[field.key] : undefined
      if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') continue
      let value: unknown = raw
      try {
        if (['integer', 'belongsTo', 'user', 'orgUnit'].includes(field.type)) value = Number(raw)
        else if (field.type === 'boolean') value = raw === true || raw === 'true'
        else value = String(raw)
        value = fieldValue(field, value)
      } catch {
        continue
      }
      if (['attachment', 'json', 'hasMany'].includes(field.type)) continue
      if (field.type === 'orgUnit') {
        // Only a unit the field may newly choose.
        const unit = await choosableUnits(
          db,
          resource.fields[field.key] as { types?: readonly string[] },
          actor
        )
          .where('u.id', Number(value))
          .first('u.id', 'u.name', db.raw("to_jsonb(u) ->> 'code' AS code"), db.raw(UNIT_ANCESTORS))
        if (!unit) continue
        options[field.key] = [unitChoice(unit)]
      }
      if (field.type === 'user') {
        // The unit is chosen later in the form; saving checks the record's unit.
        const user = await eligibleUsers(db, null, actor)
          .where('u.id', Number(value))
          .first('u.id', 'u.full_name', avatarVersionColumn(db, 'u.id'))
        if (!user) continue
        const choices = options[field.key] ?? (options[field.key] = [])
        if (!choices.some((option) => option.value === String(user.id)))
          choices.push({
            value: String(user.id),
            label: String(user.full_name || `#${user.id}`),
            avatarUrl: avatarUrlFor(user.id, user.avatar_version),
          })
      }
      if (field.type === 'lookup' || field.type === 'belongsTo') {
        const choices = options[field.key] ?? []
        if (!choices.some((option) => option.value === String(value))) {
          if (field.type === 'lookup') continue
          const target = registry.get(field.resource)
          const title = await titler(ctx, target)
          if (field.choices) {
            // Only a target the field may newly choose, under the same authorization as a list.
            const page = await list(
              ctx,
              target.name,
              actor,
              { ids: [Number(value)], limit: 1, estimate: false },
              field.choices.where
            )
            if (!page.data.length) continue
            choices.push({
              value: String(page.data[0].id),
              label: title(page.data[0]) ?? `#${page.data[0].id}`,
            })
          } else
            try {
              // Authorized exactly like opening the related record.
              const current = await show(ctx, target.name, Number(value), actor)
              choices.push({
                value: String(current.data.id),
                label: title(current.data) ?? `#${current.data.id}`,
              })
            } catch (error) {
              if (!unreachable(error)) throw error
              continue
            }
        }
      }
      defaults[field.key] = value as SerializedRecord[string]
    }
  // A requested unit starts the picker on it when it is one the actor may choose (the unit
  // page's «إنشاء الملف», ADR 057 §2); saving checks it again.
  const unitRequested = requested?.orgUnitId
  if (
    id === undefined &&
    (typeof unitRequested === 'string' || typeof unitRequested === 'number') &&
    units.some((unit) => String(unit.id) === String(unitRequested))
  )
    defaults.orgUnitId = Number(unitRequested)
  // A required belongsTo whose actor can choose only one record starts on it (#115, ADR 030);
  // saving still authorizes the reference.
  if (id === undefined)
    for (const [key, only] of onlyChoice) if (defaults[key] === undefined) defaults[key] = only
  return {
    mode: action,
    name,
    label: resource.label.ar,
    recordLabel: resource.recordLabel?.ar ?? null,
    fields,
    /** Initial values of a create form, already checked against the actor's access. */
    defaults,
    inline,
    options,
    relationSearch,
    // The code follows the name, so a picker search finds a unit by either (ADR 057 §3).
    orgUnits: units.map((row) => ({
      value: String(row.id),
      label: row.code ? `${String(row.name)} (${String(row.code)})` : String(row.name),
    })),
    scoped: resource.scoped,
    /** The belongsTo field whose record decides the unit; the form shows no unit picker. */
    scopeFrom: resource.scope?.from ?? null,
    /** A unit profile: the unit is chosen on create and fixed afterwards (ADR 057 §2). */
    orgUnitFixed: resource.orgUnitProfile !== undefined,
    /** A person profile: the person is chosen on create and fixed afterwards (ADR 058 §7). */
    personFixed: resource.personProfile === true,
    record: record
      ? serialize(resource, await hydrateOne(db, resource, record, ctx.attachments), ability, actor)
      : null,
  }
}

/** Choices of a belongsTo or user field in a form or filter; see ResourceService.relationOptions. */
export async function relationOptions(
  ctx: ResourceContext,
  name: string,
  key: string,
  actor: Actor,
  options: RelationOptionsRequest = {}
) {
  if (ctx.registry.get(name).fields[key]?.type === 'user')
    return userOptions(ctx, name, key, actor, options)
  if (ctx.registry.get(name).fields[key]?.type === 'orgUnit')
    return unitOptions(ctx, name, key, actor, options)
  const form = await editor(ctx, name, actor, options.id)
  const field = form.fields.find((entry) => entry.key === key)
  if (!field || (field.type !== 'belongsTo' && field.type !== 'manyToMany'))
    throw forbiddenField('ليس لديك صلاحية لهذا الحقل')
  const target = ctx.registry.get(field.resource)
  const page = await list(
    ctx,
    target.name,
    actor,
    { search: options.search, cursor: options.cursor, limit: 50, estimate: false },
    field.type === 'belongsTo' ? field.choices?.where : undefined
  )
  const title = await titler(ctx, target)
  return {
    data: page.data.map((row) => ({
      value: String(row.id),
      label: title(row) ?? `#${row.id}`,
    })),
    nextCursor: page.meta.nextCursor,
  }
}

/**
 * Choices for a user field. A form lists active members of the record's unit or its
 * ancestors (the users the record is visible to through membership); a filter lists
 * active users who share organization scope with the actor. Only names are returned.
 */
async function userOptions(
  ctx: ResourceContext,
  name: string,
  key: string,
  actor: Actor,
  options: { id?: number; search?: string; cursor?: string; orgUnitId?: number; purpose?: string }
) {
  const resource = ctx.registry.get(name)
  let path: string | null = null
  if (options.purpose === 'filter') {
    const field = describe(ctx, name, actor).fields.find((entry) => entry.key === key)
    if (!field?.filterable) throw forbiddenField('ليس لديك صلاحية لهذا الحقل')
  } else {
    const form = await editor(ctx, name, actor, options.id)
    if (!form.fields.some((entry) => entry.key === key))
      throw forbiddenField('ليس لديك صلاحية لهذا الحقل')
    if (resource.scoped) {
      const unit =
        options.orgUnitId ??
        (form.record?.orgUnitId === undefined ? undefined : Number(form.record.orgUnitId))
      // Without a unit (for example an inline row) the choices follow the actor's scope;
      // saving still checks the record's unit.
      if (unit !== undefined) {
        const row = await ctx.db('org_units').where('id', unit).first('path')
        // Only units the actor works in (or the record's current unit) may be probed.
        if (
          !row ||
          (!inOrgScope(row.path, actor.orgPaths) && Number(unit) !== Number(form.record?.orgUnitId))
        )
          return { data: [], nextCursor: null }
        path = String(row.path)
      }
    }
  }
  let after = 0
  if (options.cursor !== undefined && options.cursor !== '') {
    after = Number(options.cursor)
    if (!Number.isSafeInteger(after) || after < 0) throw invalidCursor()
  }
  const query = eligibleUsers(ctx.db, path, actor)
    .where('u.id', '>', after)
    .orderBy('u.id')
    .limit(51)
    .select('u.id', 'u.full_name', avatarVersionColumn(ctx.db, 'u.id'))
  if (options.search) query.whereILike('u.full_name', `%${escapeLike(options.search)}%`)
  const rows = await query
  return {
    data: rows.slice(0, 50).map((row) => ({
      value: String(row.id),
      label: String(row.full_name || `#${row.id}`),
      avatarUrl: avatarUrlFor(row.id, row.avatar_version),
    })),
    nextCursor: rows.length > 50 ? String(rows[49].id) : null,
  }
}

/** Units an orgUnit field may newly choose: in the actor's scope and of its types. */
function choosableUnits(
  db: ResourceContext['db'],
  field: { types?: readonly string[] },
  actor: Actor
) {
  const query = db('org_units as u').where((scope) => {
    if (!actor.orgPaths.length) scope.whereRaw('FALSE')
    for (const path of actor.orgPaths) scope.orWhereRaw('u.path <@ ?::ltree', [path])
  })
  if (field.types) query.whereIn('u.type', [...field.types])
  return query
}

/** Name, code and the ancestor names of a unit, as its choice is labelled. */
function unitChoice(row: { id: unknown; name: unknown; code?: unknown; ancestors?: unknown }) {
  const title = row.code ? `${row.name} (${row.code})` : String(row.name)
  return {
    value: String(row.id),
    label: row.ancestors ? `${title} — ${row.ancestors}` : title,
  }
}

const UNIT_ANCESTORS =
  "(SELECT string_agg(a.name, ' / ' ORDER BY nlevel(a.path)) FROM org_units a WHERE a.path @> u.path AND a.id <> u.id) AS ancestors"

/** Choices of an orgUnit field in a form or filter (ADR 057 §4); see relationOptions. */
async function unitOptions(
  ctx: ResourceContext,
  name: string,
  key: string,
  actor: Actor,
  options: RelationOptionsRequest
) {
  const field = ctx.registry.get(name).fields[key]
  if (field?.type !== 'orgUnit') throw forbiddenField('ليس لديك صلاحية لهذا الحقل')
  if (options.purpose === 'filter') {
    const described = describe(ctx, name, actor).fields.find((entry) => entry.key === key)
    if (!described?.filterable) throw forbiddenField('ليس لديك صلاحية لهذا الحقل')
  } else {
    const form = await editor(ctx, name, actor, options.id)
    if (!form.fields.some((entry) => entry.key === key))
      throw forbiddenField('ليس لديك صلاحية لهذا الحقل')
  }
  let after = 0
  if (options.cursor !== undefined && options.cursor !== '') {
    after = Number(options.cursor)
    if (!Number.isSafeInteger(after) || after < 0) throw invalidCursor()
  }
  const query = choosableUnits(ctx.db, field, actor)
    .where('u.id', '>', after)
    .orderBy('u.id')
    .limit(51)
    .select(
      'u.id',
      'u.name',
      ctx.db.raw("to_jsonb(u) ->> 'code' AS code"),
      ctx.db.raw(UNIT_ANCESTORS)
    )
  if (options.search) {
    const pattern = `%${escapeLike(options.search)}%`
    query.where((inner) =>
      inner.whereILike('u.name', pattern).orWhereRaw("to_jsonb(u) ->> 'code' ILIKE ?", [pattern])
    )
  }
  const rows = await query
  return {
    data: rows.slice(0, 50).map(unitChoice),
    nextCursor: rows.length > 50 ? String(rows[49].id) : null,
  }
}

/**
 * A form field as the editor sends it: a multiple attachment field carries its resolved
 * limit, a date or datetime field its limits resolved for today ('today' becomes the date),
 * and a function default is left out (the form receives its value in `defaults`).
 */
function editorField(key: string, field: Field, clock: Clock): ResourceField {
  const sent = wireField(key, field)
  if (sent.type === 'attachment' && sent.multiple) return { ...sent, max: attachmentLimit(field) }
  if (sent.type === 'date' || sent.type === 'datetime') {
    for (const side of ['min', 'max'] as const)
      if (sent[side] !== undefined) sent[side] = resolveBound(field, side, clock)
  }
  return sent
}
