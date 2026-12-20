import type { Knex } from 'knex'
import type { ResourceRegistry } from '../resource/registry.js'
import type { Action, RecordData, SerializedRecord } from '../resource/types.js'
import type { Actor } from '../auth/ability.js'
import type {
  ApplicationNavigation,
  ResourceDescription,
  ResourceNavigation,
} from './presentation.js'
import type { ResourceContext } from './resource/shared.js'
import type { AttachmentPreviewOptions } from '../attachments/attachment_service.js'
import * as read from './resource/read.js'
import * as query from './resource/query.js'
import * as form from './resource/editor.js'
import * as write from './resource/write.js'
import { transition, type TransitionOptions } from './resource/lifecycle.js'
import { assertTimeZone } from '../workflows/calendar.js'
import { restore } from './resource/trash.js'
import {
  exportCsv,
  exportXlsx,
  type CsvExport,
  type ExportOptions,
  type XlsxExport,
} from './resource/export.js'
import type { AggregateOptions, AggregateRow, ListOptions } from './resource/query.js'
import type { SystemSaveOptions } from './resource/write.js'
import type { ReferenceRefusal } from './resource/shared.js'

export { canQueryField } from './resource/shared.js'
export type { ReferenceRefusal } from './resource/shared.js'
export type {
  AggregateOptions,
  AggregateRow,
  ListOptions,
  ListFilterScalar,
  ListFilterValue,
} from './resource/query.js'
export { EXPORT_ROW_LIMIT, guardFormula } from './resource/export.js'
export type { CsvExport, ExportOptions, XlsxExport } from './resource/export.js'
export type { SystemSaveOptions } from './resource/write.js'

/**
 * Authorized reads and writes of registered resources. The work is done by the modules
 * under ./resource (query, read, editor, write, lifecycle); this class keeps the public
 * surface and hands them its database and registry.
 */
export class ResourceService {
  private context: ResourceContext

  /**
   * `attachments.pdfPreview: false` reports PDFs as download-only in summaries (ADR 047).
   * `timeZone` (an IANA name, default UTC) decides the `{YYYY}` year of sequence formats and
   * the day of `'today'` defaults and date limits; pass the system's `timeZone`.
   * `report` receives each link refused because the writer may not view the linked record
   * (#234): the writer gets the uniform 422 of a missing link, the administrator the
   * missing rule. Default: console.warn; pass the application logger.
   */
  constructor(
    private db: Knex,
    private registry: ResourceRegistry,
    options: {
      attachments?: AttachmentPreviewOptions
      timeZone?: string
      report?: (refusal: ReferenceRefusal) => void
    } = {}
  ) {
    this.context = {
      db,
      registry,
      attachments: options.attachments,
      report: options.report,
      ...(options.timeZone ? { timeZone: assertTimeZone(options.timeZone) } : {}),
    }
  }

  /**
   * Runs work in one database transaction; pass the transaction to save(), transition(),
   * restore() or amend() so several reads and writes commit or roll back together.
   */
  async transaction<T>(work: (trx: Knex.Transaction) => Promise<T>): Promise<T> {
    return this.db.transaction(work)
  }

  /** The Arabic label of a registered resource, for notifications and titles. */
  label(name: string) {
    return this.registry.get(name).label.ar
  }

  /** Project navigation is derived from registered resources and the current actor. */
  navigation(actor: Actor): ResourceNavigation {
    return read.navigation(this.context, actor)
  }
  /**
   * The applications the actor may open with their tabs: designed pages, then resource
   * lists (#217). `navigation()` keeps the earlier one-link-per-resource shape.
   */
  applications(actor: Actor): ApplicationNavigation {
    return read.applications(this.context, actor)
  }

  describe(name: string, actor: Actor): ResourceDescription {
    return read.describe(this.context, name, actor)
  }

  /**
   * Authorizes one record for collaboration features (comments, tags, assignments...).
   * Scope and conditional rules apply exactly as for show/update.
   */
  async access(
    name: string,
    id: number,
    actor: Actor,
    action: Action = 'view',
    db: Knex = this.db
  ) {
    return read.access(this.context, name, id, actor, action, db)
  }

  /** Whether a (possibly other) actor may perform an action on a record; never throws for denial. */
  async permits(name: string, id: number, actor: Actor, action: Action = 'view') {
    return read.permits(this.context, name, id, actor, action)
  }

  async list(name: string, actor: Actor, options: ListOptions = {}) {
    return query.list(this.context, name, actor, options)
  }

  /**
   * Counts and totals over the records the actor may view, grouped by queryable fields,
   * for dashboards. Authorization is list()'s: the same rules, organization scope and
   * soft-delete filter apply, and every grouped, totalled or filtered field must be one
   * the actor may query (E_FIELD_FORBIDDEN otherwise), so no hidden value leaks.
   */
  async aggregate(
    name: string,
    actor: Actor,
    options: AggregateOptions = {}
  ): Promise<{ rows: AggregateRow[]; truncated: boolean }> {
    return query.aggregate(this.context, name, actor, options)
  }

  /**
   * Tag names used on records the actor may view, at most `limit` (1-200), for tag
   * suggestions. Authorization is list()'s: rules, organization scope and soft delete.
   */
  async tagNames(name: string, actor: Actor, limit = 200): Promise<string[]> {
    return query.tagNames(
      this.context,
      name,
      actor,
      Math.max(1, Math.min(200, Math.floor(Number(limit)) || 200))
    )
  }

  /**
   * Titles of records the actor may view, read under the actor's field access (#32).
   * Records the actor cannot view are left out; callers fall back to the record id.
   * A caller holding a transaction passes it as `db`: every read then runs on it, so
   * titles never waits for a second pool connection while that transaction holds one.
   */
  async titles(
    name: string,
    ids: readonly number[],
    actor: Actor,
    db?: Knex
  ): Promise<Map<number, string>> {
    return read.titles(this.context, name, ids, actor, db)
  }

  async show(name: string, id: number, actor: Actor) {
    return read.show(this.context, name, id, actor)
  }

  async relationOptions(
    name: string,
    key: string,
    actor: Actor,
    options: {
      id?: number
      search?: string
      cursor?: string
      /** User fields: the organization unit chosen in the form. */
      orgUnitId?: number
      /** User fields: choices for a list filter instead of a form. */
      purpose?: 'form' | 'filter'
    } = {}
  ) {
    return form.relationOptions(this.context, name, key, actor, options)
  }

  /** Deferred relation reads re-authorize the parent and each child on every request. */
  async children(name: string, id: number, actor: Actor) {
    return read.recordChildren(this.context, name, id, actor)
  }

  /**
   * The lines of a printed document (ADR 048), authorized like children(): the hasMany
   * field's rules and level, the child's view permission and each line's scope apply,
   * and a group is read only when the record exposes it (`serialize`, or `list` and
   * `show`) or one of the resource's code print templates declares it. Each group holds up
   * to `limit` rows (`hasMore` beyond) with the display rows of the lines' relations.
   */
  async documentLines(
    name: string,
    id: number,
    actor: Actor,
    options: { fields: readonly string[]; limit: number }
  ) {
    return read.documentLines(this.context, name, id, actor, options.fields, options.limit)
  }

  /** Active lookup labels for the lookup fields the actor may read on this resource. */
  async lookups(name: string, actor: Actor) {
    return read.lookups(this.context, name, actor)
  }

  /** The last 50 recorded mutations of one record, after authorizing the record itself. */
  async activity(name: string, id: number, actor: Actor) {
    return read.activity(this.context, name, id, actor)
  }

  /**
   * Inline children and recent activity of one record, authorized with a single record
   * read (for deferred page props that would otherwise read the record twice).
   */
  async details(name: string, id: number, actor: Actor) {
    return read.details(this.context, name, id, actor)
  }

  /** show(), children() and activity() of one record from a single record read. */
  async record(name: string, id: number, actor: Actor) {
    return read.recordPage(this.context, name, id, actor)
  }

  /**
   * The unit profiles of one organization unit the actor may read (ADR 057 §2), for the
   * unit page: each profile resource that admits the unit, its profile when the actor may
   * view it, and whether the actor may create a missing one.
   */
  async orgUnitProfiles(unitId: number, actor: Actor) {
    return read.orgUnitProfiles(this.context, unitId, actor)
  }

  /**
   * The person profiles of one person the actor may read (ADR 058 §7): one entry per profile
   * resource the actor may view, its profile when the actor may view it, and whether the
   * actor may create a missing one. 404 when the person does not exist.
   */
  async personProfiles(personId: number, actor: Actor) {
    return read.personProfiles(this.context, personId, actor)
  }

  /**
   * The form description for create (no id) or update. `defaults` pre-fills a create form
   * (#48), for example `?defaults[violation]=13`: only visible form fields are used, a
   * related record must be viewable by the actor and a lookup must be active. Anything else
   * is dropped. Defaults are only initial values; saving validates as usual.
   */
  async editor(
    name: string,
    actor: Actor,
    id?: number,
    request: { defaults?: Record<string, unknown> } = {}
  ) {
    return form.editor(this.context, name, actor, id, request)
  }

  async save(
    name: string,
    actor: Actor,
    input: RecordData,
    id?: number,
    transaction?: Knex.Transaction
  ): Promise<SerializedRecord> {
    return write.persist(this.context, name, actor, input, id, transaction)
  }

  /**
   * A write decided by module code rather than by a user's role rules: state transitions,
   * snapshots and listener updates. It runs the validator, hooks, lookup, relation and
   * attachment checks, versioning and the audit trail exactly like save(), and skips only
   * the actor's role rules and organization scope. Values may set any stored field except
   * inline children; a sequence field takes an explicit value only with `reason`, for
   * example to keep the number an imported document carried (see Field.sequence). Updates
   * merge the given values into the stored record.
   * Returns the full stored record; module code must not send it to users unfiltered.
   */
  async systemSave(
    name: string,
    values: RecordData,
    id: number | undefined,
    options: SystemSaveOptions
  ): Promise<RecordData> {
    return write.systemSave(this.context, name, values, id, options)
  }

  /**
   * Moves the records whose scope follows this parent (`scope: { from }`) to the parent's
   * current organization unit, through systemSave. Call it from a listener on the parent's
   * `updated` event, or right after moving the parent. Returns the number of moved records.
   */
  async rehome(
    parentName: string,
    parentId: number,
    options: Omit<SystemSaveOptions, 'version'>
  ): Promise<number> {
    return write.rehome(this.context, parentName, parentId, options)
  }

  async transition(
    name: string,
    id: number,
    actor: Actor,
    action: 'delete' | 'submit' | 'cancel',
    version?: unknown,
    transaction?: Knex.Transaction,
    /** `{ reason }` of a cancel; see Resource.cancel (#135). */
    options?: TransitionOptions
  ) {
    return transition(this.context, name, id, actor, action, version, transaction, options)
  }

  /**
   * Restores a soft-deleted record (ADR 046). Authorized by the actor's delete rule: its
   * conditions and organization scope are evaluated on the deleted record (404 outside
   * the scope or when the record is not deleted, 403 when a condition refuses). Records a
   * `restore` activity and a `<module>.<resource>.restored` event.
   */
  async restore(name: string, id: number, actor: Actor, transaction?: Knex.Transaction) {
    return restore(this.context, name, id, actor, transaction)
  }

  /**
   * The currently filtered list as CSV (BOM, CRLF), read through list() with the same
   * authorization, filters, search, tag and sort; columns are the list fields the actor
   * may read, as display values. Above EXPORT_ROW_LIMIT rows it is 422 E_EXPORT_LIMIT.
   * Every export is recorded in the activity log (`core.exports`, `exported`).
   */
  async export(name: string, actor: Actor, options: ExportOptions = {}): Promise<CsvExport> {
    return exportCsv(this.context, name, actor, options)
  }

  /**
   * The same export as an Excel workbook: one right-to-left sheet with a bold header, typed
   * numbers, amounts and dates, the same limit and an audit entry with `format: 'xlsx'`.
   */
  async exportXlsx(name: string, actor: Actor, options: ExportOptions = {}): Promise<XlsxExport> {
    return exportXlsx(this.context, name, actor, options)
  }

  /**
   * Amend-by-copy: a cancelled document is copied into a new draft that points to
   * it through amended_from_id, together with its inline lines. The original stays
   * cancelled and unchanged; sequence fields receive new numbers.
   */
  async amend(name: string, id: number, actor: Actor, transaction?: Knex.Transaction) {
    return write.amend(this.context, name, id, actor, transaction)
  }
}
