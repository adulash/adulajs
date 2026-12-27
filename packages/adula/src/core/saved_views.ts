import type { Knex } from 'knex'
import type { ResourceRegistry } from '../resource/registry.js'
import type { Resource } from '../resource/types.js'
import { buildAbility, type Actor, type AdulaAbility } from '../auth/ability.js'
import { AdulaError, assertFeature } from '../admin/errors.js'
import { hasFeature } from '../resource/features.js'
import { canQueryField } from '../admin/resource_service.js'
import { logActivity } from './activity.js'
import { ActorStore } from '../auth/actor_store.js'
import { filterCondition, type ListFilterValue } from '../admin/resource/query.js'
import { offersShare, SHARE_ACTION } from './roles.js'

export type SavedViewQuery = {
  search?: string
  sort?: string
  direction?: 'asc' | 'desc'
  /** Equality values or the operator objects of ADR 046 ({ in }, { gte, lte }, { empty }). */
  filters?: Record<string, ListFilterValue>
}
/**
 * Who a shared view reaches besides its author (#147, ADR 065). A reader matches when they
 * hold one of `roles` (at any assignment) and belong to one of `units` or a unit below it;
 * null leaves that dimension unlimited.
 */
export type SavedViewAudience = { roles: number[] | null; units: number[] | null }
/** The roles and units an author may name in an audience (ADR 065 §4). */
export type SavedViewAudienceOptions = {
  roles: { id: number; name: string }[]
  units: { id: number; name: string }[]
}
export type SavedView = {
  id: number
  name: string
  query: SavedViewQuery
  shared: boolean
  own: boolean
  /** The audience of the actor's own shared view; never sent with a colleague's view. */
  audience?: SavedViewAudience | null
}

const NAME_LIMIT = 60
const VIEW_LIMIT = 50
/** Shared views are visible to every viewer of a resource; cap them per resource. */
const SHARED_LIMIT = 100
const ACTIVITY_RESOURCE = 'core.saved_views'
/** Roles and units one audience may name, each. */
const AUDIENCE_LIMIT = 50

/** The fields a view queries: its sort, its filters and, with a search, every searchable field. */
function queriedKeys(resource: Resource, query: SavedViewQuery) {
  return [
    ...(query.sort ? [query.sort] : []),
    ...Object.keys(query.filters ?? {}),
    ...(query.search
      ? Object.entries(resource.fields)
          .filter(([, field]) => field.searchable)
          .map(([key]) => key)
      : []),
  ]
}

/** Publishing a view to colleagues takes the resource's own `share` action (ADR 065). */
export function canShareViews(resource: Resource, ability: AdulaAbility) {
  return offersShare(resource) && ability.can(SHARE_ACTION, resource.name)
}

/** Distinct positive integer ids, null for none; anything else is refused. */
function audienceIds(value: unknown, label: string): number[] | null {
  if (value === undefined || value === null) return null
  if (!Array.isArray(value) || !value.every((id) => Number.isInteger(id) && id > 0))
    throw new AdulaError(422, 'E_VIEW_AUDIENCE', `قائمة ${label} في جمهور العرض غير صالحة`)
  const ids = [...new Set(value as number[])].sort((a, b) => a - b)
  if (ids.length > AUDIENCE_LIMIT)
    throw new AdulaError(
      422,
      'E_VIEW_AUDIENCE',
      `جمهور العرض يقبل ${AUDIENCE_LIMIT} من ${label} على الأكثر`
    )
  return ids.length ? ids : null
}

function storedIds(value: unknown): number[] | null {
  return Array.isArray(value) ? value.map(Number) : null
}

/**
 * A saved view is stored user input that later drives a list query, so every key
 * is validated against the resource definition before it is written and again
 * when it is read back: a field that stopped being sortable or filterable must
 * not resurrect as an unchecked query parameter after an upgrade.
 */
export class SavedViews {
  constructor(
    private db: Knex,
    private registry: ResourceRegistry
  ) {}

  async list(name: string, actor: Actor): Promise<SavedView[]> {
    const { resource, ability } = this.authorize(name, actor)
    // A resource without saved views lists none (ADR 063); stored rows stay for re-enabling.
    if (!hasFeature(resource, 'savedViews')) return []
    // Own views first, so colleagues' shared views can never crowd them out. A colleague's
    // view reaches only its audience (ADR 065): a role or unit id that no longer exists
    // matches nobody, so a deletion narrows a view and never widens it.
    const rows = await this.db('saved_views')
      .where('resource', resource.name)
      .where((where) =>
        where.where('user_id', actor.id).orWhere((shared) =>
          shared
            .where('shared', true)
            .whereRaw(
              `(audience_roles IS NULL OR audience_roles &&
                 ARRAY(SELECT role_id FROM user_roles WHERE user_id = ?)::integer[])`,
              [actor.id]
            )
            .whereRaw(
              `(audience_units IS NULL OR EXISTS (
                 SELECT 1 FROM org_units u
                 WHERE u.id = ANY(saved_views.audience_units) AND ?::ltree[] <@ u.path))`,
              [actor.orgPaths]
            )
        )
      )
      .orderByRaw('(user_id = ?) DESC', [actor.id])
      .orderBy('name')
      .limit(VIEW_LIMIT + SHARED_LIMIT)
    // A colleague's shared view reaches this reader only while its author still holds
    // `share` (ADR 065): a view whose author lost the right stays with its author.
    const authors = new Map<number, Promise<boolean>>()
    const store = new ActorStore(this.db, this.registry)
    const mayShare = (userId: number) => {
      if (!authors.has(userId))
        authors.set(
          userId,
          store
            .load(userId)
            .then((author) =>
              canShareViews(resource, buildAbility(author.rules, this.registry.all()))
            )
        )
      return authors.get(userId)!
    }
    const views: SavedView[] = []
    for (const row of rows) {
      const own = Number(row.user_id) === actor.id
      const query = this.sanitize(resource, row.query)
      if (!query) continue
      // Another user's view whose sort, filters or search touch a field this reader may not
      // query would hand over that user's stored values on it (and the list refuses it).
      if (
        !own &&
        !queriedKeys(resource, query).every((key) => canQueryField(resource, actor, ability, key))
      )
        continue
      if (!own && !(await mayShare(Number(row.user_id)))) continue
      views.push({
        id: Number(row.id),
        name: String(row.name),
        query,
        shared: Boolean(row.shared),
        own,
        ...(own ? { audience: this.storedAudience(row) } : {}),
      })
    }
    return views
  }

  async save(
    name: string,
    actor: Actor,
    input: { name: string; query: unknown; shared?: boolean; audience?: unknown }
  ): Promise<SavedView> {
    const { resource, ability } = this.authorize(name, actor)
    assertFeature(resource, 'savedViews')
    const label = typeof input.name === 'string' ? input.name.trim() : ''
    if (!label || label.length > NAME_LIMIT)
      throw new AdulaError(422, 'E_VIEW_NAME', 'اسم العرض مطلوب ولا يتجاوز 60 حرفاً')
    const query = this.sanitize(resource, input.query, true)!
    // A view may only query what its author may query; stored filters must not probe hidden fields.
    for (const key of queriedKeys(resource, query))
      if (!canQueryField(resource, actor, ability, key))
        throw new AdulaError(403, 'E_FIELD_FORBIDDEN', `لا يمكنك الاستعلام بهذا الحقل: ${key}`)
    const shared = input.shared === true
    // Publishing a view into colleagues' lists takes the `share` action on the resource.
    if (shared && !canShareViews(resource, ability))
      throw new AdulaError(403, 'E_FORBIDDEN', 'مشاركة العرض تتطلب صلاحية المشاركة في هذا الكيان')
    const existing = await this.db('saved_views')
      .where({ user_id: actor.id, resource: resource.name, name: label })
      .first('id', 'shared', 'audience_roles', 'audience_units')
    // A private view has no audience; a shared one names only what the author may offer.
    // Re-saving a shared view without `audience` keeps the stored one, so leaving it out
    // never opens the view to everybody; null or empty lists clear it.
    const audience = !shared
      ? null
      : input.audience === undefined && existing?.shared
        ? this.storedAudience(existing)
        : await this.audience(actor, input.audience)
    if (shared && !existing?.shared) {
      const [{ count }] = await this.db('saved_views')
        .where({ resource: resource.name, shared: true })
        .count<{ count: string }[]>('* as count')
      if (Number(count) >= SHARED_LIMIT)
        throw new AdulaError(422, 'E_VIEW_LIMIT', 'بلغ هذا الكيان الحد الأقصى للعروض المشتركة')
    }
    if (!existing) {
      const [{ count }] = await this.db('saved_views')
        .where({ user_id: actor.id, resource: resource.name })
        .count<{ count: string }[]>('* as count')
      if (Number(count) >= VIEW_LIMIT)
        throw new AdulaError(422, 'E_VIEW_LIMIT', 'بلغت الحد الأقصى للعروض المحفوظة لهذا الكيان')
    }
    const values = {
      user_id: actor.id,
      resource: resource.name,
      name: label,
      query: JSON.stringify(query),
      shared,
      audience_roles: audience?.roles ?? null,
      audience_units: audience?.units ?? null,
      updated_at: this.db.fn.now(),
    }
    const [row] = existing
      ? await this.db('saved_views').where('id', existing.id).update(values).returning('*')
      : await this.db('saved_views').insert(values).returning('*')
    await this.auditImpersonation(actor, Number(row.id), 'saved_view_saved', {
      resource: resource.name,
      name: label,
      shared,
      ...(audience ? { audience } : {}),
    })
    return { id: Number(row.id), name: label, query, shared, own: true, audience }
  }

  /**
   * The roles and units the actor may name in a shared view's audience (ADR 065 §4): units
   * within the actor's organization scope (its units and those below them), and roles held
   * deployment-wide or at a unit the actor's scope names (#124). Others are never offered,
   * so the options reveal nothing about the rest of the organization.
   */
  async audienceOptions(name: string, actor: Actor): Promise<SavedViewAudienceOptions> {
    const { resource, ability } = this.authorize(name, actor)
    assertFeature(resource, 'savedViews')
    if (!canShareViews(resource, ability))
      throw new AdulaError(403, 'E_FORBIDDEN', 'مشاركة العرض تتطلب صلاحية المشاركة في هذا الكيان')
    return this.options(actor)
  }

  async remove(name: string, actor: Actor, id: number) {
    const { resource } = this.authorize(name, actor)
    const removed = await this.db('saved_views')
      .where({ id, resource: resource.name, user_id: actor.id })
      .del()
    if (!removed) throw new AdulaError(404, 'E_VIEW_NOT_FOUND', 'العرض المحفوظ غير موجود')
    await this.auditImpersonation(actor, id, 'saved_view_removed', { resource: resource.name })
  }

  /**
   * Saved views are personal preferences and are not audited for their owner; a change
   * made by an administrator impersonating the owner is recorded with both identities.
   */
  private async auditImpersonation(
    actor: Actor,
    viewId: number,
    action: string,
    changes: Record<string, unknown>
  ) {
    if (!actor.impersonatorId) return
    await logActivity(this.db, {
      resource: ACTIVITY_RESOURCE,
      recordId: viewId,
      actorId: actor.id,
      impersonatorId: actor.impersonatorId,
      action,
      changes,
    })
  }

  private async options(actor: Actor): Promise<SavedViewAudienceOptions> {
    const paths = actor.orgPaths
    const [roles, units] = await Promise.all([
      this.db('roles as r')
        .whereExists((held) =>
          held
            .select(this.db.raw('1'))
            .from('user_roles as ur')
            .leftJoin('org_units as o', 'o.id', 'ur.org_unit_id')
            .whereRaw('ur.role_id = r.id')
            .where((where) =>
              where
                .whereNull('ur.org_unit_id')
                .orWhereRaw('?::ltree[] @> o.path', [paths])
                .orWhereRaw('?::ltree[] <@ o.path', [paths])
            )
        )
        .orderBy([{ column: 'r.name' }, { column: 'r.id' }])
        .select('r.id', 'r.name'),
      this.db('org_units')
        .whereRaw('?::ltree[] @> path', [paths])
        .orderBy([{ column: 'name' }, { column: 'id' }])
        .select('id', 'name'),
    ])
    const entries = (rows: { id: unknown; name: unknown }[]) =>
      rows.map((row) => ({ id: Number(row.id), name: String(row.name) }))
    return { roles: entries(roles), units: entries(units) }
  }

  /** Validates an audience against the actor's options; null when it limits nothing. */
  private async audience(actor: Actor, value: unknown): Promise<SavedViewAudience | null> {
    if (value === undefined || value === null) return null
    if (typeof value !== 'object' || Array.isArray(value))
      throw new AdulaError(422, 'E_VIEW_AUDIENCE', 'جمهور العرض غير صالح')
    const input = value as Record<string, unknown>
    for (const key of Object.keys(input))
      if (key !== 'roles' && key !== 'units')
        throw new AdulaError(422, 'E_VIEW_AUDIENCE', `مفتاح غير مدعوم في جمهور العرض: ${key}`)
    const roles = audienceIds(input.roles, 'الأدوار')
    const units = audienceIds(input.units, 'الوحدات')
    if (!roles && !units) return null
    const options = await this.options(actor)
    const offered = (list: { id: number }[]) => new Set(list.map((entry) => entry.id))
    const roleIds = offered(options.roles)
    const unitIds = offered(options.units)
    if (roles?.some((id) => !roleIds.has(id)))
      throw new AdulaError(422, 'E_VIEW_AUDIENCE', 'جمهور العرض يضم دورًا خارج النطاق المتاح')
    if (units?.some((id) => !unitIds.has(id)))
      throw new AdulaError(422, 'E_VIEW_AUDIENCE', 'جمهور العرض يضم وحدة خارج النطاق المتاح')
    return { roles, units }
  }

  private storedAudience(row: Record<string, unknown>): SavedViewAudience | null {
    if (!row.shared) return null
    const roles = storedIds(row.audience_roles)
    const units = storedIds(row.audience_units)
    return roles || units ? { roles, units } : null
  }

  private authorize(name: string, actor: Actor): { resource: Resource; ability: AdulaAbility } {
    const resource = this.registry.get(name)
    const ability = buildAbility(actor.rules, this.registry.all())
    if (!resource.actions.includes('view') || !ability.can('view', resource.name))
      throw new AdulaError(403, 'E_FORBIDDEN', 'ليس لديك صلاحية لهذا الكيان')
    return { resource, ability }
  }

  /** Returns null for a stored view the resource no longer supports; throws on user input. */
  private sanitize(resource: Resource, value: unknown, strict = false): SavedViewQuery | null {
    const reject = (code: string, message: string) => {
      if (strict) throw new AdulaError(422, code, message)
      return null
    }
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return reject('E_VIEW_QUERY', 'تعريف العرض غير صالح')
    const input = value as Record<string, unknown>
    for (const key of Object.keys(input))
      if (!['search', 'sort', 'direction', 'filters'].includes(key))
        return reject('E_VIEW_QUERY', `مفتاح غير مدعوم في العرض: ${key}`)
    const query: SavedViewQuery = {}
    if (input.search !== undefined && input.search !== null && input.search !== '') {
      if (typeof input.search !== 'string' || input.search.length > 200)
        return reject('E_VIEW_QUERY', 'نص البحث غير صالح')
      if (!Object.values(resource.fields).some((field) => field.searchable))
        return reject('E_VIEW_QUERY', 'هذا الكيان لا يدعم البحث النصي')
      query.search = input.search
    }
    if (input.sort !== undefined && input.sort !== null && input.sort !== '') {
      if (typeof input.sort !== 'string' || !resource.fields[input.sort]?.sortable)
        return reject('E_VIEW_QUERY', 'حقل الفرز غير مدعوم')
      query.sort = input.sort
      if (input.direction !== undefined && input.direction !== null) {
        if (input.direction !== 'asc' && input.direction !== 'desc')
          return reject('E_VIEW_QUERY', 'اتجاه الفرز غير صالح')
        query.direction = input.direction
      }
    } else if (input.direction !== undefined && input.direction !== null && input.direction !== '')
      return reject('E_VIEW_QUERY', 'اتجاه الفرز يحتاج حقل فرز')
    if (input.filters !== undefined && input.filters !== null) {
      if (typeof input.filters !== 'object' || Array.isArray(input.filters))
        return reject('E_VIEW_QUERY', 'تصفية العرض غير صالحة')
      const filters: Record<string, ListFilterValue> = {}
      for (const [key, entry] of Object.entries(input.filters as Record<string, unknown>)) {
        if (!resource.fields[key]?.filterable)
          return reject('E_VIEW_QUERY', `حقل التصفية غير مدعوم: ${key}`)
        if (entry === undefined || entry === '') continue
        if (
          entry !== null &&
          typeof entry !== 'string' &&
          typeof entry !== 'number' &&
          typeof entry !== 'boolean'
        ) {
          // An operator object is checked exactly as the list will check it.
          try {
            filterCondition(key, resource.fields[key], entry)
          } catch {
            return reject('E_VIEW_QUERY', `قيمة التصفية غير صالحة: ${key}`)
          }
          filters[key] = JSON.parse(JSON.stringify(entry)) as ListFilterValue
          continue
        }
        filters[key] = entry
      }
      if (Object.keys(filters).length) query.filters = filters
    }
    return query
  }
}
