import type {
  Action,
  Field,
  Label,
  RecordFeature,
  Scalar,
  SerializedRecord,
} from '../resource/types.js'

/** A field as it is sent to pages: its key, and a default only when it is a value. */
type WireField<F> = F extends unknown ? Omit<F, 'default'> & { default?: Scalar | string[] } : never
/**
 * A field as forms and pages receive it. A function default is left out (the create form
 * receives its value in `defaults`), and date limits are resolved for today (#115).
 */
export type ResourceField = WireField<Field> & {
  key: string
  /**
   * Set on a related column (`'employee.jobTitle'`, ADR 062): a display-only column showing
   * `field` of the record `link` points to. Rows carry the value under `key` only when the
   * reader may view that record and field; otherwise the key is absent («غير متاح»).
   */
  relatedColumn?: { link: string; field: string; resource: string }
}
/** Per-record permissions; `restore` appears on rows of a trashed list (ADR 046). */
export type RecordPermissions = Partial<Record<Action | 'restore', boolean>>
/**
 * Records of another resource linking to a record through a belongsTo field that declares
 * `related` (ADR 060): one section of the record dialog.
 */
export type RelatedSection = {
  /** `<resource>.<field>`, unique per record. */
  key: string
  /** The dependent resource the rows belong to. */
  resource: string
  /** Its belongsTo field linking to the record; `?related[field]=id` lists them all. */
  field: string
  label: Label
  /** Newest first, at most RELATED_SECTION_LIMIT, each with `_title`. */
  rows: SerializedRecord[]
  /** Per row id, like list(). */
  permissions: Record<string, RecordPermissions>
  /** Display rows of the users and records the rows reference, like list(). */
  related: Record<string, SerializedRecord[]>
  /** Options of the dependent's lookup fields, like lookups(), so values show by label. */
  lookups: Record<string, { value: string; label: string }[]>
  /** More rows than the section shows. */
  hasMore: boolean
  /** The actor may create a dependent record with the link preset (`?defaults[field]=id`). */
  canCreate: boolean
}
export type ResourceDescription = {
  name: string
  label: string
  /** Singular record noun in Arabic, or null when the resource does not declare one. */
  recordLabel: string | null
  /** Arabic create-button text, or null to derive «إضافة <recordLabel>» (or «إضافة سجل»). */
  createLabel: string | null
  fields: ResourceField[]
  list: string[]
  show: string[]
  searchable: boolean
  canCreate: boolean
  scoped: boolean
  submittable: boolean
  /**
   * Whether cancelling a submitted document needs a reason (Resource.cancel.requireReason,
   * #135), so the cancel dialog marks its reason box required. Optional for compatibility.
   */
  requireCancelReason?: boolean
  /**
   * Whether the actor may open «المحذوفات» (the trashed list) and restore records: the
   * resource offers delete and the actor holds it (ADR 046). Optional for compatibility
   * with descriptions built by older code.
   */
  trash?: boolean
  /** The list can be exported as CSV through GET …/export (ADR 046). */
  exportable?: boolean
  /**
   * Whether the actor may publish a saved view to colleagues: the resource offers saved
   * views and the actor holds `share` on it (#147, ADR 065). The list offers the shared
   * option only when true. Optional for compatibility with descriptions built by older code.
   */
  canShareViews?: boolean
  /** Whether GET …/bulk may offer any action to this actor; the list decides each action. */
  bulk?: boolean
  /**
   * Print templates declared in code (ADR 048); present only when the resource has some.
   * GET …/print-templates also lists administrator templates.
   */
  printTemplates?: { key: string; label: Label }[]
  /**
   * The record features the resource offers (ADR 063); the interface shows only these.
   * Optional for compatibility with descriptions built by older code: absent means all.
   */
  features?: RecordFeature[]
}
export type ResourceNavigation = {
  name: string
  label: string
  href: string
  module: string
  /** Arabic module label, for grouping the navigation by module (1.2; optional for compatibility). */
  moduleLabel?: string
}[]

/** One tab of an application (#217): a designed page or a resource list. */
export type ApplicationTab = {
  /** The page key, or the resource name for a list. */
  key: string
  kind: 'page' | 'resource'
  label: string
  /** The tab's address; addresses beneath it belong to the same tab. */
  href: string
  /** The page's icon key (`Module.pages[].icon`), for the project-owned icon map. */
  icon?: string
}

/**
 * The applications the actor may open, in registration order (#217). Each has at least one
 * tab; `href` is its first tab. `ResourceNavigation` stays available beside it.
 */
export type ApplicationNavigation = {
  /** The module name; the stable menu-order id is `module.<name>`. */
  name: string
  label: string
  href: string
  tabs: ApplicationTab[]
  /** Shortcuts to other applications the actor may open (`Module.links`, #239). */
  links: ApplicationLink[]
}[]

/** A shortcut to another application, resolved for the actor (#239). */
export type ApplicationLink = {
  /** The target application's module name. */
  module: string
  /** The target tab's key, when the link names one. */
  tab?: string
  label: string
  href: string
}
