import { unitTitles } from '../../org/unit_titles.js'
import { subject } from '@casl/ability'
import type { Knex } from 'knex'
import type { Action, Label, RecordData, Resource, SerializedRecord } from '../../resource/types.js'
import { columnName, identifier } from '../../resource/define_resource.js'
import { featuresOf, hasFeature } from '../../resource/features.js'
import {
  buildAbility,
  canRecord,
  inOrgScope,
  type Actor,
  type AdulaAbility,
} from '../../auth/ability.js'
import { accessibleBy } from '../../auth/sql.js'
import { fromRow, serialize } from '../contracts.js'
import { AdulaError, assertFeature, notFound } from '../errors.js'
import { avatarUrlFor, avatarVersionColumn } from '../../core/user_avatars.js'
import { offersShare, SHARE_ACTION } from '../../core/roles.js'
import { formatTitle, titleFields } from '../record_title.js'
import { labelText } from '../../languages/catalog.js'
import type {
  ApplicationNavigation,
  RelatedSection,
  ResourceDescription,
  ResourceNavigation,
} from '../presentation.js'
import { linkVariesByRecord, list } from './query.js'
import { wireField } from '../../resource/dynamic.js'
import {
  authorizeAction,
  canQueryField,
  columns,
  fieldLevel,
  find,
  hydrate,
  permissions,
  readableField,
  requireRecord,
  type ResourceContext,
  loadRelated,
} from './shared.js'

/**
 * Whether the actor's navigation lists the resource: not an inline child, not left out with
 * `nav: false`, offered and permitted for viewing, and not read only for record titles.
 */
function listedResources(ctx: ResourceContext, actor: Actor, ability: AdulaAbility) {
  const { registry } = ctx
  const children = new Set(
    registry
      .all()
      .flatMap((resource) =>
        Object.values(resource.fields).flatMap((field) =>
          field.type === 'hasMany' ? [field.resource] : []
        )
      )
  )
  return (resource: Resource) =>
    !children.has(resource.name) &&
    resource.nav !== false &&
    resource.actions.includes('view') &&
    (!resource.scoped || actor.orgPaths.length > 0) &&
    ability.can('view', resource.name) &&
    // A role that may add records keeps the entry: creating and importing start there.
    (ability.can('create', resource.name) || !referenceOnly(resource, actor))
}

/** Project navigation is derived from registered resources and the current actor. */
export function navigation(ctx: ResourceContext, actor: Actor): ResourceNavigation {
  const { registry } = ctx
  const listed = listedResources(ctx, actor, buildAbility(actor.rules, registry.all()))
  return registry
    .all()
    .filter(listed)
    .map((resource) => ({
      name: resource.name,
      label: resource.label.ar,
      href: `/resources/${resource.name}`,
      module: registry.owner(resource.name),
      moduleLabel:
        registry.modules().find((module) => module.name === registry.owner(resource.name))?.label
          .ar ?? registry.owner(resource.name),
    }))
}

/**
 * The applications the actor may open, each with its tabs (#217): its designed pages
 * (`Module.pages`), then the lists of its resources, in declared order, or in the module's
 * `tabs` order. A page shows when the
 * actor holds its action on its resource; an application without a tab is left out, so every
 * entry opens a page that works. Labels are Arabic; `localizeApplications` translates them.
 */
export function applications(ctx: ResourceContext, actor: Actor): ApplicationNavigation {
  const { registry } = ctx
  const ability = buildAbility(actor.rules, registry.all())
  const listed = listedResources(ctx, actor, ability)
  const apps = registry.modules().flatMap((module) => {
    const pages = (module.pages ?? [])
      .filter((page) => {
        const resource = registry.get(page.resource)
        const action = page.action ?? 'view'
        return (
          resource.actions.includes(action) &&
          (!resource.scoped || actor.orgPaths.length > 0) &&
          ability.can(action, resource.name) &&
          (action !== 'view' ||
            ability.can('create', resource.name) ||
            !referenceOnly(resource, actor))
        )
      })
      .map((page) => ({
        key: page.key,
        kind: 'page' as const,
        label: page.label.ar,
        href: page.route,
        ...(page.icon ? { icon: page.icon } : {}),
      }))
    const lists = module.resources.filter(listed).map((resource) => ({
      key: resource.name,
      kind: 'resource' as const,
      label: resource.label.ar,
      href: `/resources/${resource.name}`,
    }))
    // The module's `tabs` order first, then the tabs it does not name in the default order.
    const order = new Map((module.tabs ?? []).map((key, index) => [key, index]))
    const tabs = [...pages, ...lists]
      .map((tab, index) => ({ tab, rank: order.get(tab.key) ?? order.size + index }))
      .sort((a, b) => a.rank - b.rank)
      .map(({ tab }) => tab)
    if (!tabs.length) return []
    return [{ name: module.name, label: module.label.ar, href: tabs[0].href, tabs }]
  })
  // Shortcuts resolve against what the actor may open: a link to an application, or a tab of
  // it, the actor cannot see is left out, so every link shown opens a working page.
  const byName = new Map(apps.map((app) => [app.name, app]))
  return apps.map((app) => {
    const module = registry.modules().find((candidate) => candidate.name === app.name)!
    // Two links that open the same page for this actor (the application, and its first tab
    // by name) show once.
    const shown = new Set<string>()
    const links = (module.links ?? []).flatMap((link) => {
      const target = byName.get(link.module)
      if (!target) return []
      const tab = link.tab === undefined ? undefined : target.tabs.find((t) => t.key === link.tab)
      if (link.tab !== undefined && !tab) return []
      if (shown.has(tab?.href ?? target.href)) return []
      shown.add(tab?.href ?? target.href)
      return [
        {
          module: target.name,
          ...(link.tab !== undefined ? { tab: link.tab } : {}),
          label: link.label?.ar ?? tab?.label ?? target.label,
          href: tab?.href ?? target.href,
        },
      ]
    })
    return { ...app, links }
  })
}

/**
 * Whether the actor reads the resource only to name its records: every rule that grants
 * `view` on it is limited to its title fields (#141). Such a role reads the resource for
 * titles, pickers and inherited scope checks, so navigation does not present it. A rule
 * meant only for references must therefore name title fields (the resource's `title`).
 */
function referenceOnly(resource: Resource, actor: Actor) {
  const title = new Set(titleFields(resource))
  const grants = actor.rules.filter((rule) => {
    const actions = Array.isArray(rule.action) ? rule.action : [rule.action]
    return (
      !rule.inverted &&
      (rule.subject === resource.name || rule.subject === 'all') &&
      (actions.includes('view') || actions.includes('manage'))
    )
  })
  return (
    grants.length > 0 &&
    grants.every((rule) => rule.fields?.length && rule.fields.every((key) => title.has(key)))
  )
}

export function describe(ctx: ResourceContext, name: string, actor: Actor): ResourceDescription {
  const resource = ctx.registry.get(name)
  const ability = authorizeAction(ctx, resource, actor, 'view')
  const serialized = new Set(resource.serialize ?? [...resource.list, ...resource.show])
  const fields = Object.entries(resource.fields)
    .filter(
      ([key]) =>
        serialized.has(key) &&
        actor.permissionLevel >= fieldLevel(resource, key) &&
        ability.can('view', name, key)
    )
    .map(([key, field]) => ({
      ...wireField(key, field),
      sortable: Boolean(field.sortable && canQueryField(resource, actor, ability, key)),
      filterable: Boolean(field.filterable && canQueryField(resource, actor, ability, key)),
    }))
  const own = new Set(fields.map((field) => field.key))
  // Related columns follow their link's visibility; the values follow the linked resource.
  for (const { key, link, field } of relatedColumns(resource)) {
    if (!own.has(link)) continue
    const target = ctx.registry.get((resource.fields[link] as { resource: string }).resource)
    // Its definition only to a reader who may read that field at all; others get its label.
    const readable =
      target.actions.includes('view') &&
      ability.can('view', target.name, field) &&
      actor.permissionLevel >= fieldLevel(target, field)
    const shown = (
      readable
        ? { ...wireField(key, target.fields[field]) }
        : { type: 'string', label: target.fields[field].label }
    ) as Record<string, unknown>
    // Display only: nothing of the target's storage, form or query behavior comes along.
    for (const prop of ['column', 'required', 'unique', 'visibleWhen', 'default', 'searchable'])
      delete shown[prop]
    // Right after its link and any earlier column of the same link, as pages order by fields.
    let at = fields.findIndex((entry) => entry.key === link) + 1
    while (fields[at]?.relatedColumn?.link === link) at++
    fields.splice(at, 0, {
      ...shown,
      key,
      sortable: false,
      filterable: false,
      relatedColumn: { link, field, resource: target.name },
    } as (typeof fields)[number])
  }
  const visible = new Set(fields.map((field) => field.key))
  const searchable = Object.entries(resource.fields).filter(([, field]) => field.searchable)
  return {
    name,
    label: resource.label.ar,
    recordLabel: resource.recordLabel?.ar ?? null,
    createLabel: resource.createLabel?.ar ?? null,
    fields,
    list: (resource.listColumns ?? resource.list).filter((key) => visible.has(key)),
    show: (resource.showColumns ?? resource.show).filter((key) => visible.has(key)),
    searchable:
      searchable.length > 0 &&
      searchable.every(([key]) => canQueryField(resource, actor, ability, key)),
    canCreate: resource.actions.includes('create') && ability.can('create', name),
    scoped: resource.scoped,
    submittable: Boolean(resource.submittable),
    requireCancelReason: Boolean(resource.cancel?.requireReason),
    trash: resource.actions.includes('delete') && ability.can('delete', name),
    exportable: hasFeature(resource, 'export'),
    features: featuresOf(resource),
    canShareViews: offersShare(resource) && ability.can(SHARE_ACTION, name),
    bulk: (['delete', 'submit', 'cancel', 'update'] as const).some(
      (action) => resource.actions.includes(action) && ability.can(action, name)
    ),
    ...(resource.printTemplates?.length
      ? {
          printTemplates: resource.printTemplates.map((template) => ({
            key: template.key,
            label: template.label,
          })),
        }
      : {}),
  }
}

/** Authorizes one record for collaboration features; see ResourceService.access. */
export async function access(
  ctx: ResourceContext,
  name: string,
  id: number,
  actor: Actor,
  action: Action,
  db: Knex
) {
  let resource: Resource
  try {
    resource = ctx.registry.get(name)
  } catch {
    throw notFound('الكيان غير موجود')
  }
  if (!Number.isSafeInteger(id) || id <= 0) throw notFound()
  const ability = authorizeAction(ctx, resource, actor, action)
  const record = await find(db, resource, actor, ability, id)
  requireRecord(ability, actor, resource, action, record)
  return { resource, record, ability }
}

/** Whether a (possibly other) actor may perform an action on a record; never throws for denial. */
export async function permits(
  ctx: ResourceContext,
  name: string,
  id: number,
  actor: Actor,
  action: Action
) {
  try {
    await access(ctx, name, id, actor, action, ctx.db)
    return true
  } catch (error) {
    if (error instanceof AdulaError && [403, 404].includes(error.status)) return false
    throw error
  }
}

/** Display rows of the users and related records referenced by the given records. */
export async function preload(
  ctx: ResourceContext,
  resource: Resource,
  records: RecordData[],
  actor: Actor
) {
  const { db, registry } = ctx
  const related: Record<string, SerializedRecord[]> = {}
  const ability = buildAbility(actor.rules, registry.all())
  for (const [key, field] of Object.entries(resource.fields)) {
    if (field.type === 'user' && records.length) {
      const ids = records
        .filter((record) => key in serialize(resource, record, ability, actor))
        .map((record) => record[key])
        .filter((v) => v !== null && v !== undefined) as number[]
      // A display name only: readers of the record need not read account e-mails.
      if (ids.length) {
        const users = await db('users as u')
          .whereIn('u.id', [...new Set(ids)])
          .select('u.id', 'u.full_name', avatarVersionColumn(db, 'u.id'))
        related[key] = users.map((row) => ({
          id: Number(row.id),
          fullName: String(row.full_name ?? ''),
          // The versioned picture, or null so the page shows initials and requests nothing.
          avatarUrl: avatarUrlFor(row.id, row.avatar_version),
        }))
      }
      continue
    }
    if (field.type === 'orgUnit' && records.length) {
      const ids = records
        .filter((record) => key in serialize(resource, record, ability, actor))
        .map((record) => record[key])
        .filter((v) => v !== null && v !== undefined) as number[]
      // A reader of the record may read the unit's name and code, as for its own unit.
      if (ids.length) related[key] = await unitTitles(ctx.db, ids)
      continue
    }
    if ((field.type !== 'belongsTo' && field.type !== 'manyToMany') || !records.length) continue
    const target = registry.get(field.resource)
    // As titles(): a resource that offers no view lends no rows, whatever a broad rule grants.
    if (!target.actions.includes('view') || !ability.can('view', target.name)) continue
    const ids = records
      .filter((record) => key in serialize(resource, record, ability, actor))
      // A manyToMany value is an array of ids; its related rows title every link.
      .flatMap((record) => record[key])
      .filter((v) => v !== null && v !== undefined) as number[]
    if (!ids.length) continue
    const query = accessibleBy(
      db(`${target.name} as r`).whereIn('r.id', ids).whereNull('r.deleted_at'),
      ability,
      actor,
      'view',
      target
    ).select(columns(target, ability))
    if (target.scoped) query.select('ou.path as org_path')
    const rows = await query
    const targets = await hydrate(
      db,
      target,
      await loadRelated(
        db,
        target,
        rows.map((r: RecordData) => fromRow(r, target)),
        ability
      ),
      ctx.attachments
    )
    const title = await titler(ctx, target)
    related[key] = targets.map((r) => {
      const row = serialize(target, r, ability, actor)
      // `_title` cannot collide with a field key; clients label the relation with it.
      return { ...row, _title: title(row) }
    })
  }
  return related
}

/**
 * The related columns (`'<belongsTo>.<field>'`, ADR 062) of a resource's list and details.
 */
export function relatedColumns(resource: Resource) {
  const keys = new Set([...(resource.listColumns ?? []), ...(resource.showColumns ?? [])])
  return [...keys]
    .filter((key) => key.includes('.'))
    .map((key) => {
      const [link, field] = key.split('.')
      return { key, link, field }
    })
}

/**
 * Copies related column values (ADR 062) into serialized rows from the related rows preload()
 * loaded: one batched query per relation, under the linked resource's own rules, relation
 * conditions, scope and field rules. A value appears only when the actor may view the linked
 * record and that field; a hidden linked record and a missing one both leave the key out
 * (clients show «غير متاح»). An empty link shows an empty value.
 */
export function withRelatedColumns(
  resource: Resource,
  rows: SerializedRecord[],
  related: Record<string, SerializedRecord[]>
) {
  const paths = relatedColumns(resource)
  if (!paths.length) return rows
  return rows.map((row) => {
    const values: SerializedRecord = { ...row }
    for (const { key, link, field } of paths) {
      if (!(link in row)) continue
      const id = row[link]
      if (id === null || id === undefined) {
        values[key] = null
        continue
      }
      const linked = related[link]?.find((entry) => String(entry.id) === String(id))
      if (linked && field in linked) values[key] = linked[field]
    }
    return values
  })
}

/** Formats record titles of one resource, loading the labels of its title lookups once. */
export async function titler(ctx: ResourceContext, resource: Resource, db: Knex = ctx.db) {
  const groups = titleFields(resource).flatMap((key) => {
    const field = resource.fields[key]
    return field.type === 'lookup' ? [field.group] : []
  })
  const labels = new Map<string, string>()
  if (groups.length)
    for (const row of await db('lookups')
      .whereIn('group', groups)
      .select('group', 'key', 'label_ar'))
      labels.set(`${row.group}\u0000${row.key}`, String(row.label_ar))
  return (record: SerializedRecord) =>
    formatTitle(resource, record, (group, key) => labels.get(`${group}\u0000${key}`))
}

/** Titles of records the actor may view; see ResourceService.titles. */
export async function titles(
  ctx: ResourceContext,
  name: string,
  ids: readonly number[],
  actor: Actor,
  db: Knex = ctx.db
): Promise<Map<number, string>> {
  const result = new Map<number, string>()
  let resource: Resource
  try {
    resource = ctx.registry.get(name)
  } catch {
    return result
  }
  const wanted = [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))]
  const ability = buildAbility(actor.rules, ctx.registry.all())
  if (!wanted.length || !resource.actions.includes('view') || !ability.can('view', name))
    return result
  const query = accessibleBy(
    db(`${resource.name} as r`).whereIn('r.id', wanted).whereNull('r.deleted_at'),
    ability,
    actor,
    'view',
    resource
  ).select(columns(resource, ability))
  if (resource.scoped) query.select('ou.path as org_path')
  const rows: RecordData[] = await query
  const records = await loadRelated(
    db,
    resource,
    rows.map((row) => fromRow(row, resource)),
    ability
  )
  const title = await titler(ctx, resource, db)
  for (const record of records) {
    if (!canRecord(ability, actor, resource, 'view', record)) continue
    const text = title(serialize(resource, record, ability, actor))
    if (text) result.set(Number(record.id), text)
  }
  return result
}

/** One viewable record, authorized for the actor. */
async function viewable(ctx: ResourceContext, name: string, id: number, actor: Actor) {
  const resource = ctx.registry.get(name)
  const ability = authorizeAction(ctx, resource, actor, 'view')
  const record = await find(ctx.db, resource, actor, ability, id)
  requireRecord(ability, actor, resource, 'view', record)
  return { resource, ability, record }
}

/** The serialized record with its permissions and related rows. */
async function presented(
  ctx: ResourceContext,
  resource: Resource,
  record: RecordData,
  actor: Actor,
  ability: AdulaAbility
) {
  const [hydrated] = await hydrate(ctx.db, resource, [record], ctx.attachments)
  const related = await preload(ctx, resource, [record], actor)
  // A reader of the record may read its unit's name, code and type (ADR 057 §2); clients
  // show them instead of an id.
  if (resource.scoped && record.orgUnitId !== null && record.orgUnitId !== undefined) {
    const unit = await ctx
      .db('org_units')
      .where('id', Number(record.orgUnitId))
      .first('id', 'name', 'type', ctx.db.raw("to_jsonb(org_units) ->> 'code' AS code"))
    if (unit) {
      const code = unit.code ? String(unit.code) : null
      const type = ctx.registry.orgUnitTypes()?.find((entry) => entry.key === unit.type)
      related.orgUnitId = [
        {
          id: Number(unit.id),
          name: String(unit.name),
          code,
          type: String(unit.type),
          typeLabel: type ? labelText(type.label) : String(unit.type),
          _title: code ? `${unit.name} (${code})` : String(unit.name),
        },
      ]
    }
  }
  const [data] = withRelatedColumns(
    resource,
    [serialize(resource, hydrated, ability, actor)],
    related
  )
  return {
    data,
    permissions: permissions(resource, record, actor, ability),
    related,
  }
}

/** One unit profile resource as the unit page shows it (ADR 057 §2). */
export type OrgUnitProfileEntry = {
  resource: string
  label: Label
  recordLabel: Label | null
  /** The unit's live profile the actor may view, or null when there is none to show. */
  profile: Awaited<ReturnType<typeof presented>> | null
  /** No profile is shown and the actor may create one for this unit. */
  canCreate: boolean
}

/**
 * The unit profiles of one unit the actor may read (ADR 057 §2), one entry per profile
 * resource the actor may view whose `types` admit the unit, so applications never join
 * profile tables by hand. A profile the actor may not view is shown like a missing one.
 * 404 when the unit does not exist.
 */
export async function orgUnitProfiles(
  ctx: ResourceContext,
  unitId: number,
  actor: Actor
): Promise<OrgUnitProfileEntry[]> {
  if (!Number.isSafeInteger(unitId) || unitId <= 0) throw notFound()
  const unit = await ctx.db('org_units').where('id', unitId).first('id', 'path', 'type')
  // A unit outside the reader's scope answers exactly like a missing one: its existence and
  // type are not revealed through which profile tabs it would have.
  if (!unit || !inOrgScope(unit.path, actor.orgPaths)) throw notFound()
  const ability = buildAbility(actor.rules, ctx.registry.all())
  const entries: OrgUnitProfileEntry[] = []
  for (const resource of ctx.registry.orgUnitProfiles()) {
    if (!resource.actions.includes('view') || !ability.can('view', resource.name)) continue
    const types = resource.orgUnitProfile?.types
    if (types && !types.includes(unit.type)) continue
    const row = await ctx
      .db(identifier(resource.name))
      .where('org_unit_id', unitId)
      .whereNull('deleted_at')
      .first('id')
    let profile: OrgUnitProfileEntry['profile'] = null
    if (row)
      try {
        const found = await viewable(ctx, resource.name, Number(row.id), actor)
        profile = await presented(ctx, resource, found.record, actor, found.ability)
      } catch (error) {
        if (!(error instanceof AdulaError) || ![403, 404].includes(error.status)) throw error
      }
    entries.push({
      resource: resource.name,
      label: resource.label,
      recordLabel: resource.recordLabel ?? null,
      profile,
      canCreate:
        !row &&
        resource.actions.includes('create') &&
        ability.can('create', resource.name) &&
        inOrgScope(unit.path, actor.orgPaths),
    })
  }
  return entries
}

/** One person profile resource on a person's page (ADR 058 §7); the unit page's shape. */
export type PersonProfileEntry = OrgUnitProfileEntry

/**
 * The person profiles of one person (ADR 058 §7), one entry per profile resource the actor
 * may view, so applications never join profile tables by hand. A profile the actor may not
 * view (another unit's record, a narrower rule) is shown like a missing one. 404 when the
 * person does not exist.
 */
export async function personProfiles(
  ctx: ResourceContext,
  personId: number,
  actor: Actor
): Promise<PersonProfileEntry[]> {
  if (!Number.isSafeInteger(personId) || personId <= 0) throw notFound()
  if (!(await ctx.db('users').where('id', personId).first('id'))) throw notFound()
  const ability = buildAbility(actor.rules, ctx.registry.all())
  const entries: PersonProfileEntry[] = []
  for (const resource of ctx.registry.personProfiles()) {
    if (!resource.actions.includes('view') || !ability.can('view', resource.name)) continue
    const field = resource.fields.person
    const row = await ctx
      .db(identifier(resource.name))
      .where(identifier(field?.column ?? columnName('person')), personId)
      .whereNull('deleted_at')
      // A cancelled document no longer counts, as in the unique index.
      .where((query) => {
        if (resource.submittable) query.whereNot('doc_status', 2)
      })
      .orderBy('id', 'desc')
      .first('id')
    let profile: PersonProfileEntry['profile'] = null
    if (row)
      try {
        const found = await viewable(ctx, resource.name, Number(row.id), actor)
        profile = await presented(ctx, resource, found.record, actor, found.ability)
      } catch (error) {
        if (!(error instanceof AdulaError) || ![403, 404].includes(error.status)) throw error
      }
    entries.push({
      resource: resource.name,
      label: resource.label,
      recordLabel: resource.recordLabel ?? null,
      profile,
      canCreate:
        !row &&
        resource.actions.includes('create') &&
        ability.can('create', resource.name) &&
        (!resource.scoped || actor.orgPaths.length > 0),
    })
  }
  return entries
}

export async function show(ctx: ResourceContext, name: string, id: number, actor: Actor) {
  const { resource, ability, record } = await viewable(ctx, name, id, actor)
  return presented(ctx, resource, record, actor, ability)
}

/** Deferred relation reads re-authorize the parent and each child on every request. */
export async function recordChildren(ctx: ResourceContext, name: string, id: number, actor: Actor) {
  const { resource, ability, record } = await viewable(ctx, name, id, actor)
  return childrenOf(ctx, resource, record, actor, ability)
}

/**
 * The lines of a printed document (ADR 048): the named hasMany fields, up to `limit` rows
 * each, with the display rows of the lines' own relations. See ResourceService.documentLines.
 */
export async function documentLines(
  ctx: ResourceContext,
  name: string,
  id: number,
  actor: Actor,
  keys: readonly string[],
  limit: number
) {
  const { resource, ability, record } = await viewable(ctx, name, id, actor)
  return childrenOf(ctx, resource, record, actor, ability, keys, { limit, related: true })
}

/** Inline children of an already authorized parent record. */
async function childrenOf(
  ctx: ResourceContext,
  resource: Resource,
  parent: RecordData,
  actor: Actor,
  ability: AdulaAbility,
  keys: readonly string[] = resource.show,
  options: { limit?: number; related?: boolean } = {}
) {
  const name = resource.name
  const id = Number(parent.id)
  const limit = options.limit ?? 100
  // A line group is readable where the record exposes it (serialize, or list and show),
  // or where the resource's own code print templates declare it (ADR 048). Declaring a
  // group in a code print template is the resource author exposing it like a detail field:
  // children() returns it to any caller that names it, not only to printing (the record
  // page itself names `show`).
  const exposed = new Set([
    ...(resource.serialize ?? [...resource.list, ...resource.show]),
    ...(resource.printTemplates ?? []).flatMap((template) => Object.keys(template.lines ?? {})),
  ])
  const result: Record<
    string,
    { rows: SerializedRecord[]; hasMore: boolean; related?: Record<string, SerializedRecord[]> }
  > = {}
  for (const key of keys) {
    const field = resource.fields[key]
    if (
      field?.type !== 'hasMany' ||
      !ability.can('view', subject(name, parent), key) ||
      actor.permissionLevel < fieldLevel(resource, key)
    )
      continue
    if (!exposed.has(key)) continue
    const child = ctx.registry.get(field.resource)
    if (!ability.can('view', child.name) || !child.actions.includes('view')) continue
    const rows = await accessibleBy(
      ctx.db(`${child.name} as r`).whereNull('r.deleted_at'),
      ability,
      actor,
      'view',
      child
    )
      .where(`r.${child.fields[field.foreignKey].column ?? columnName(field.foreignKey)}`, id)
      .select([...columns(child, ability), ...(child.scoped ? ['ou.path as org_path'] : [])])
      .orderBy('r.id')
      .limit(limit + 1)
    const hydrated = await hydrate(
      ctx.db,
      child,
      await loadRelated(
        ctx.db,
        child,
        rows.slice(0, limit).map((row: RecordData) => fromRow(row, child)),
        ability
      ),
      ctx.attachments
    )
    // Related rows are loaded when asked for, or when the child shows related columns (ADR 062).
    const linked =
      options.related || relatedColumns(child).length
        ? await preload(ctx, child, hydrated, actor)
        : undefined
    const serialized = hydrated.map((row) => serialize(child, row, ability, actor))
    result[key] = {
      rows: linked ? withRelatedColumns(child, serialized, linked) : serialized,
      hasMore: rows.length > limit,
      ...(options.related ? { related: linked } : {}),
    }
  }
  return result
}

/** Active lookup labels for the lookup fields the actor may read on this resource. */
export async function lookups(ctx: ResourceContext, name: string, actor: Actor) {
  const options: Record<string, { value: string; label: string }[]> = {}
  for (const field of describe(ctx, name, actor).fields) {
    if (field.type !== 'lookup') continue
    const rows = await ctx
      .db('lookups')
      .where({ group: field.group, active: true })
      .orderBy(['sort', 'id'])
      .select('key', 'label_ar')
    options[field.key] = rows.map((row) => ({ value: row.key, label: row.label_ar }))
  }
  return options
}

/** The last 50 recorded mutations of one record, after authorizing the record itself. */
export async function activity(ctx: ResourceContext, name: string, id: number, actor: Actor) {
  const { resource, ability, record } = await viewable(ctx, name, id, actor)
  assertFeature(resource, 'activity')
  return activityOf(ctx, resource, record, ability, actor)
}

/** Inline children and recent activity of one record from a single record read. */
/** Rows a related section shows at most; «عرض الكل» opens the rest (ADR 060). */
export const RELATED_SECTION_LIMIT = 10

/**
 * Records of other resources that link to this one through a belongsTo field declaring
 * `related` (ADR 060), one section per field in registry order. Each section is the
 * dependent resource's own list (`list()` with the `related` option): the same rules,
 * relation conditions, organization scope and field rules, newest first, at most
 * RELATED_SECTION_LIMIT rows. A section is left out when the actor may not list the
 * dependent resource or read its link field.
 */
async function relatedOf(
  ctx: ResourceContext,
  resource: Resource,
  record: RecordData,
  actor: Actor,
  ability: AdulaAbility
): Promise<RelatedSection[]> {
  const sections: RelatedSection[] = []
  for (const dependent of ctx.registry.all())
    for (const [field, definition] of Object.entries(dependent.fields)) {
      if (
        definition.type !== 'belongsTo' ||
        !definition.related ||
        definition.resource !== resource.name ||
        !dependent.actions.includes('view') ||
        !ability.can('view', dependent.name) ||
        !ability.can('view', dependent.name, field) ||
        actor.permissionLevel < fieldLevel(dependent, field) ||
        linkVariesByRecord(ability, dependent, field)
      )
        continue
      // Newest first whatever the dependent's own default sort: `id` is always queryable.
      const page = await list(ctx, dependent.name, actor, {
        related: { field, id: Number(record.id) },
        sort: 'id',
        direction: 'desc',
        limit: RELATED_SECTION_LIMIT,
        estimate: false,
      })
      sections.push({
        key: `${dependent.name}.${field}`,
        resource: dependent.name,
        field,
        label: definition.related.label,
        rows: page.data,
        permissions: page.permissions,
        related: page.related,
        // Lookup values show by their labels, as in the dependent's own list.
        lookups: await lookups(ctx, dependent.name, actor),
        hasMore: page.meta.nextCursor !== null,
        canCreate:
          dependent.actions.includes('create') &&
          dependent.form.includes(field) &&
          !dependent.fields[field].sequence &&
          ability.can('create', dependent.name, field) &&
          actor.permissionLevel >= fieldLevel(dependent, field),
      })
    }
  return sections
}

export async function details(ctx: ResourceContext, name: string, id: number, actor: Actor) {
  const { resource, ability, record } = await viewable(ctx, name, id, actor)
  return {
    children: await childrenOf(ctx, resource, record, actor, ability),
    relatedRecords: await relatedOf(ctx, resource, record, actor, ability),
    activity: await activityOf(ctx, resource, record, ability, actor),
  }
}

/** show(), children() and activity() of one record from a single record read. */
export async function recordPage(ctx: ResourceContext, name: string, id: number, actor: Actor) {
  const { resource, ability, record: found } = await viewable(ctx, name, id, actor)
  return {
    ...(await presented(ctx, resource, found, actor, ability)),
    children: await childrenOf(ctx, resource, found, actor, ability),
    relatedRecords: await relatedOf(ctx, resource, found, actor, ability),
    activity: await activityOf(ctx, resource, found, ability, actor),
  }
}

/**
 * The record's recent activity. Each entry names only fields the viewer may read
 * (readableField, as the field history); an update names the fields its field history
 * recorded, plus the inline line groups it wrote, so entries stored with every submitted
 * key are narrowed too.
 */
async function activityOf(
  ctx: ResourceContext,
  resource: Resource,
  record: RecordData,
  ability: AdulaAbility,
  actor: Actor
) {
  // The log still records every write; a resource without `activity` only hides it (ADR 063).
  if (!hasFeature(resource, 'activity')) return []
  const rows = await ctx
    .db('activities as a')
    .leftJoin('users as u', 'u.id', 'a.actor_id')
    .where({ 'a.resource': resource.name, 'a.record_id': Number(record.id) })
    .orderBy('a.id', 'desc')
    .limit(50)
    .select(
      'a.id',
      'a.action',
      'a.changes',
      'a.actor_id',
      'a.created_at',
      'u.full_name as actor_name',
      avatarVersionColumn(ctx.db, 'a.actor_id')
    )
  const updates = rows.filter((row) => row.action === 'update').map((row) => Number(row.id))
  const changed = new Map<number, string[]>()
  if (updates.length)
    for (const change of await ctx
      .db('field_changes')
      .whereIn('activity_id', updates)
      .orderBy('id')
      .select('activity_id', 'field')) {
      const keys = changed.get(Number(change.activity_id)) ?? []
      if (!keys.includes(String(change.field))) keys.push(String(change.field))
      changed.set(Number(change.activity_id), keys)
    }
  const named = (row: { id: unknown; action: unknown; changes?: { fields?: unknown } }) => {
    const stored = Array.isArray(row.changes?.fields) ? row.changes.fields.map(String) : []
    if (row.action !== 'update') return stored
    const keys = [...(changed.get(Number(row.id)) ?? [])]
    for (const key of stored)
      if (resource.fields[key]?.type === 'hasMany' && !keys.includes(key)) keys.push(key)
    return keys
  }
  // A cancel reason stored in a field is that field's value: shown only to who may read it.
  const reasonField = resource.cancel?.reasonField
  const reasonReadable =
    !reasonField || readableField(resource, record, ability, actor, reasonField)
  return rows.map((row) => ({
    id: Number(row.id),
    action: String(row.action) as Action,
    fields: named(row).filter((key) => readableField(resource, record, ability, actor, key)),
    actorId: Number(row.actor_id),
    // A display name only: record viewers need not be able to read account e-mails.
    actorName: row.actor_name ? String(row.actor_name) : null,
    actorAvatarUrl: avatarUrlFor(row.actor_id, row.avatar_version),
    /** Why the action was taken: a cancel reason (#135) or the reason module code gave. */
    reason:
      typeof row.changes?.reason === 'string' && (row.action !== 'cancel' || reasonReadable)
        ? (row.changes.reason as string)
        : null,
    /**
     * @deprecated Always null. Kept so project-owned copies of resource-show from
     * earlier releases still compile; they fall back to the actor id.
     */
    actorEmail: null as string | null,
    createdAt: new Date(row.created_at).toISOString(),
  }))
}
