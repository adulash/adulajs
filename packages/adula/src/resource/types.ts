import type { Knex } from 'knex'
import type { LucidModel } from '@adonisjs/lucid/types/model'
import type { WorkflowDefinition } from '../workflows/define_workflow.js'
import type { Conditions } from '../auth/conditions.js'
import type { Actor } from '../auth/ability.js'

/**
 * A display label. Arabic is required: it is the base language of every system.
 * Other languages are optional; a missing `label.<lang>` falls back to `label.ar`.
 */
export type Label = { ar: string; en?: string; [language: string]: string | undefined }
export type Action = 'view' | 'create' | 'update' | 'delete' | 'submit' | 'cancel' | 'amend'
/** A record feature a resource may offer (ADR 063); see Resource.features. */
export type RecordFeature =
  | 'comments'
  | 'follow'
  | 'tags'
  | 'assignments'
  | 'history'
  | 'activity'
  | 'print'
  | 'savedViews'
  | 'import'
  | 'export'
export type Scalar = string | number | boolean | null
export type RecordData = Record<string, unknown>
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }
export type SerializedRecord = Record<string, JsonValue>
/** One choice of an enum or multiSelect field: the stored value and its display label. */
export type FieldOption = { value: string; label: Label }
/**
 * Length limits and an anchored pattern of a text-like field. `pattern` is a RegExp
 * source matched against the whole value, trimmed except for text (wrapped in `^(?:…)$`).
 */
export type TextConstraints = {
  /** Minimum length in characters. */
  min?: number
  /**
   * Maximum length in characters. The column caps it: 255 for string, 254 for email,
   * 32 for phone and 2048 for url.
   */
  max?: number
  /** RegExp source the whole value must match (trimmed except for text): `'\\d{10}'` means ten digits. */
  pattern?: string
}
/**
 * Numeric limits. Money limits are canonical minor units (integer strings or safe
 * integers); decimal and percent limits are decimal strings or numbers.
 */
export type NumberConstraints = {
  /** Smallest allowed value. */
  min?: number | string
  /** Largest allowed value. */
  max?: number | string
}
/**
 * Limits of a date or datetime field: a canonical value (`'2026-01-01'`, or a UTC timestamp
 * with milliseconds for datetime) or a relative token resolved when the value is written,
 * in the system time zone (`ResourceService` option `timeZone`): `'today'` (for datetime,
 * the start of today as `min` and its end as `max`) and, for datetime, `'now'`. A relative
 * limit is checked on a create and on a changed value only, so an unchanged older value
 * never blocks an edit.
 */
export type DateConstraints = {
  /** Earliest allowed value. */
  min?: string
  /** Latest allowed value, for example `'today'` for «never in the future». */
  max?: string
}
/** What a function `default` receives when it is evaluated, once per create or create form. */
export type DefaultContext = {
  /** The user creating the record (module code's author for a system write). */
  actor: Actor
  /** Today's date (YYYY-MM-DD) in the system time zone. */
  today: string
  /** The system time zone (an IANA name, UTC by default). */
  timeZone: string
}
/** A default computed per request, for example from the actor. */
export type DefaultFunction = (
  context: DefaultContext
) => Scalar | string[] | Promise<Scalar | string[]>
export type Field = {
  /** Field label in forms, list headers and messages. */
  label: Label
  /**
   * Column name when it is not the snake_case form of the field key.
   * @default the field key in snake_case
   */
  column?: string
  /**
   * A value is needed (at least one for multiSelect and manyToMany). The column is
   * `NOT NULL` unless the field has `visibleWhen`.
   * @default false
   */
  required?: boolean
  /**
   * A partial unique index over live rows (`WHERE deleted_at IS NULL`); on a submittable
   * resource cancelled documents do not count. Not on multiSelect, manyToMany or hasMany.
   * `{ ignoreCase: true }` (string, text, email, url and phone only) indexes `lower(column)`
   * instead, so `AB-1` and `ab-1` are duplicates; the stored value keeps its letters.
   * Arabic has no letter case, so Arabic text is compared exactly as before (hamza forms,
   * tā' marbūṭa and diacritics are not folded).
   * @default false
   */
  unique?: boolean | { ignoreCase: boolean }
  /**
   * Allowed in the list `sort` parameter. Not on multiSelect, manyToMany or hasMany.
   * @default false
   */
  sortable?: boolean
  /**
   * Part of the generated full-text search vector. Only string, text, email, url, phone,
   * enum and lookup.
   * @default false
   */
  searchable?: boolean
  /**
   * Offered as a list filter (`filters[key]=value`).
   * @default false
   */
  filterable?: boolean
  /**
   * The actor permission level needed to see or write the field. A field listed in the
   * resource's `hidden` needs at least 1.
   * @default 0
   */
  permissionLevel?: number
  /**
   * Numbering sequence key; the next number is assigned on create and the field is not
   * part of the form input. Module code may keep an existing number instead (an import
   * from a previous system): `systemSave` with a `reason` stores an explicit value that no
   * other record of the resource holds, deleted ones included.
   */
  sequence?: string
  /**
   * The pattern of the numbers `sequence` issues: literal text, `{YYYY}` for the year
   * (the counter then restarts every year) and exactly one counter `{0000}`, padded to
   * that many digits. `'ORD-{YYYY}-{0000}'` issues ORD-2026-0001. The year follows the
   * ResourceService `timeZone` option. A kept number written in this pattern moves the
   * counter past it, so it is never issued again.
   * @default `<sequence>-{000000}` (ORD-000042)
   */
  sequenceFormat?: string
  /**
   * Applied on create when the input omits the key (server side, before validation),
   * prefilled in the create form, and the column default for scalar types. An array
   * only for multiSelect. Not allowed on relations, attachments, json or sequences.
   * `'today'` on a date field and a function (see DefaultFunction) are evaluated per
   * request in the system time zone instead of when the definition loads; they have no
   * column default.
   */
  default?: Scalar | string[] | DefaultFunction
  /**
   * The field applies only while every named sibling field equals the value (or one of
   * the listed values; a multiSelect sibling must contain it). While it does not apply
   * the form hides the field, `required` is not enforced and the server stores null
   * (an empty list for manyToMany), on create and on update alike, except that an
   * update keeps the stored value of a field the actor may not write. Values are
   * canonical values of the sibling (checked by defineResource), for example '12.50'
   * for a decimal sibling with scale 2.
   */
  visibleWhen?: Record<string, Scalar | Scalar[]>
} &
  /** A single-line trimmed string, varchar(255). */
  (
    | ({ type: 'string' } & TextConstraints & {
          /** Also check the value as an e-mail address, URL or phone number. */
          format?: 'email' | 'url' | 'phone'
        })
    /**
     * `text`: unlimited text, not trimmed. `email`: a trimmed, lower-case address.
     * `url`: an absolute http(s) URL. `phone`: `+?digits`, 7 to 15 digits.
     */
    | ({ type: 'text' | 'email' | 'url' | 'phone' } & TextConstraints)
    /** A whole number. */
    | ({
        type: 'integer'
        /**
         * How lists, record details and filters show the value: `'plain'` shows the bare
         * digits (12345) for identifiers such as registration numbers; without it the value
         * is grouped (12,345).
         */
        display?: 'plain'
      } & NumberConstraints)
    /** An integer string of minor units (bigint). */
    | ({ type: 'money' } & NumberConstraints)
    /** A fixed-point number; for `percent`, '12.50' means 12.5 %. */
    | ({
        /** numeric(precision, scale); the wire value is a decimal string with `scale` digits. */
        type: 'decimal' | 'percent'
        /**
         * Total significant digits, 1 to 1000.
         * @default 18 (decimal), 7 (percent)
         */
        precision?: number
        /**
         * Fractional digits, 0 to `precision`.
         * @default 2
         */
        scale?: number
      } & NumberConstraints)
    /** `boolean`: true or false. `json`: any JSON value (jsonb). */
    | { type: 'boolean' | 'json' }
    /**
     * `date`: a calendar date `YYYY-MM-DD`. `datetime`: a UTC ISO timestamp with
     * milliseconds. `min` and `max` limit the value (see DateConstraints).
     */
    | ({ type: 'date' | 'datetime' } & DateConstraints)
    /** One value from `options`, stored as its `value`. */
    | {
        type: 'enum'
        /** The choices; values are unique and at most 255 characters. */
        options: FieldOption[]
      }
    /** Distinct values from `options` stored as a JSON array in `options` order; min/max count. */
    | {
        type: 'multiSelect'
        /** The choices; values are unique and at most 255 characters. */
        options: FieldOption[]
        /** Minimum number of selected values. */
        min?: number
        /** Maximum number of selected values. */
        max?: number
      }
    /**
     * Records of another resource linked through a join table (not a column). The value is
     * the array of linked ids; the actor must be able to view every record they add.
     */
    | {
        type: 'manyToMany'
        /** Name of the linked resource. */
        resource: string
        /**
         * Join table name.
         * @default `<owner table>_<field key in snake_case>`
         */
        table?: string
      }
    /** Uploaded files: the id of one attachments row, or a JSON array of ids when `multiple`. */
    | {
        type: 'attachment'
        /**
         * Lower-case file extensions accepted for upload, or 'any'.
         * DEFAULT_ATTACHMENT_EXTENSIONS lists documents, images and archives.
         * @default DEFAULT_ATTACHMENT_EXTENSIONS
         */
        accept?: string[] | 'any'
        /**
         * Upload size limit of each file, such as '5mb'.
         * @default '20mb'
         */
        maxSize?: string
        /**
         * Several files per record (ADR 047): the column is a JSON array of attachment ids in
         * display order; reads return the summaries in that order. Cannot be switched on or
         * off for an existing column.
         * @default false
         */
        multiple?: boolean
        /**
         * Most files of a multiple field, from 1 to 100.
         * @default MULTIPLE_ATTACHMENT_LIMIT
         */
        max?: number
      }
    /** A record of another resource (integer foreign key, `RESTRICT`). */
    | {
        type: 'belongsTo'
        /** Name of the target resource. */
        resource: string
        /**
         * Limits which viewable targets may be newly chosen, for example only active items:
         * `{ where: { active: true } }`. `where` takes role-rule conditions on the target's
         * fields (`$eq`, `$ne`, `$in`, `$lt`, `$gt`, `$like`, `'$actor.id'` on its user
         * fields). Form choices list matching targets only, and a create or a changed value
         * that does not match is refused with 422 on the field; a record already linked to a
         * target that no longer matches keeps it and still saves unchanged. Filters and
         * reads are not limited.
         */
        choices?: { where: Conditions }
        /**
         * Shows this resource's records in the target record's dialog as a section titled
         * `label`, for example on a leave's `employee` field: «الإجازات» in the employee's
         * dialog. The rows are those the viewer may list here (rules, relation conditions,
         * organization scope), at most 10, with «عرض الكل» opening this resource's list
         * filtered by the record (`?related[<field>]=<id>`) and «إضافة» opening a create form
         * with the field preset. Declared on the dependent resource, so the target's module
         * does not depend on it (ADR 060).
         */
        related?: { label: Label }
      }
    /**
     * A user of this deployment (foreign key to users). Choices are active members of
     * the record's organization unit or its ancestors; readers see only the display name.
     */
    | { type: 'user' }
    /**
     * An organization unit itself (foreign key to org_units, `RESTRICT`), for example a leave
     * request's facility (ADR 057 §4). Choices are the units inside the actor's organization
     * scope, limited to `types` when given; the server refuses another unit with
     * `422 E_ORG_UNIT_VALUE`. Displays the unit's name with its code; CSV import matches by
     * code. A unit that a value points at cannot be deleted.
     */
    | {
        type: 'orgUnit'
        /** Declared unit type keys (`Module.orgUnitTypes`) the field accepts; omitted means any. */
        types?: string[]
      }
    /** Child records of another resource that point back to this one (no column). */
    | {
        type: 'hasMany'
        /** Name of the child resource. */
        resource: string
        /** The child's belongsTo field key that references this record. */
        foreignKey: string
        /**
         * Edit the child rows inside the parent form; they are saved in the parent's
         * transaction.
         * @default false
         */
        inline?: boolean
      }
    /** A key of a lookup group managed on /admin/lookups. */
    | {
        type: 'lookup'
        /** Lookup group key, for example one declared in the module's `lookups`. */
        group: string
      }
  )
export type PrintPaper = 'A4' | 'A5' | 'Letter'
export type PrintOrientation = 'portrait' | 'landscape'
/** A total line of a print template: a stored record field, or the sum of a line column. */
export type PrintTotal =
  { label: Label; field: string } | { label: Label; lines: string; column: string }
/**
 * A print layout declared with the resource (ADR 048). Fields and line columns are
 * printed only when the reader may read them; `header` and `footer` are plain text that
 * may use `{{id}}`, `{{company}}` and `{{field.key}}` placeholders.
 */
export type PrintTemplate = {
  /** Stable key used by `?template=<key>`; lower case, not `default`. */
  key: string
  label: Label
  /** Defaults to A4. */
  paper?: PrintPaper
  /** Defaults to portrait. */
  orientation?: PrintOrientation
  header?: string
  footer?: string
  /** Record fields in print order (not hasMany). */
  fields: readonly string[]
  /** hasMany fields of the resource and the child columns to print for each. */
  lines?: Readonly<Record<string, readonly string[]>>
  /** Money or number totals: a record field, or the sum of a printed line column. */
  totals?: readonly PrintTotal[]
}
export type Resource = {
  /** Table and resource name: a lower-case letter, then lower-case letters, digits and `_`; at most 63 characters. */
  name: string
  /** The list heading, usually plural (for example «الحسابات»). */
  label: Label
  /**
   * The singular record noun (for example «حساب»). Generated pages say «إضافة حساب»
   * instead of the generic «إضافة سجل».
   */
  recordLabel?: Label
  /** Full create-button text when «إضافة <recordLabel>» does not fit (for example «مهمة جديدة»). */
  createLabel?: Label
  /**
   * Optional: AdulaJS persists through Knex and never reads it. Applications that use
   * Lucid models in their own code may keep declaring it.
   */
  model?: LucidModel
  /** `true` adds `org_unit_id`: records belong to an organization unit and follow its scope. */
  scoped: boolean
  /**
   * The organization unit of a scoped record follows a required belongsTo parent, for
   * example a clinic follows its facility. The unit is copied from the parent before
   * authorization, the actor must be able to view the parent, and the form has no unit
   * picker. `ResourceService.rehome` moves the children after the parent moves.
   *
   * `or` lists further belongsTo parents for a record whose unit comes from the narrowest
   * of several optional parents (#132): the first non-empty one of `from`, then `or` in
   * order, decides, for example `{ from: 'siteId', or: ['areaId'], fallback: 'root' }`.
   * `fallback: 'root'` places a record without any parent in the single root unit
   * (`422 E_SCOPE_ROOT` when there are several roots; a 422 on `from` when the root is
   * outside the writer's scope). With `or` or `fallback`, `from` may be optional; without
   * them a record with no parent is a 422 on `from`. Every parent resource is scoped, and
   * the writer must be able to view the parent that decides. `rehome('<parent>', id)`
   * moves only the records that parent decides.
   */
  scope?: { from: string; or?: readonly string[]; fallback?: 'root' }
  /**
   * The resource is an application's profile of an organization unit (ADR 057 §2): at most
   * one live record per unit, its unit chosen on create and fixed afterwards
   * (`422 E_PROFILE_UNIT_FIXED`). Needs `scoped: true` and no `scope.from`. `types` limits
   * the units to declared unit types (`422 E_PROFILE_TYPE`). A profile never stores a
   * structural fact: the field keys `name`, `type`, `kind`, `code`, `parent`, `parentId` and
   * `path` are refused, and so is a belongsTo to another profile.
   */
  orgUnitProfile?: { types?: readonly string[] }
  /**
   * The resource is an application's profile of a person (ADR 058 §7): a required `person`
   * user field (added when the definition omits it, first in list, form and show), one live
   * record per person, the person fixed after create (`422 E_PROFILE_PERSON_FIXED`). A person
   * profile never copies the person's identity: the field keys `name`, `fullName`, `email`,
   * `password`, `phone` and `disabledAt` are refused (`E_PROFILE_IDENTITY_FIELD`).
   */
  personProfile?: boolean
  /**
   * Records are documents: draft, submit, cancel and amend-by-copy, with workflows.
   * @default false
   */
  submittable?: boolean
  /**
   * Optimistic versions: updates send the current version and stale writes are 409.
   * @default the value of `submittable`
   */
  version?: boolean
  /** The fields by key (camelCase; the column is the snake_case key unless `column` is set). */
  fields: Record<string, Field>
  /** Field keys shown as list columns, in order (the resource's own fields only). */
  list: readonly string[]
  /**
   * The list columns as declared, in order, including related columns `'<belongsTo>.<field>'`
   * (ADR 062). Set by defineResource; `list` keeps only the resource's own field keys.
   */
  listColumns?: readonly string[]
  /**
   * The list's order when the user has chosen none: a sortable field (or `id`) and its
   * direction (ascending unless given). Ties are broken by id in the same direction.
   * @default newest first: created_at descending, then id descending
   */
  defaultSort?: { field: string; direction?: 'asc' | 'desc' }
  /** Field keys of the create and edit form, in order. */
  form: readonly string[]
  /** Field keys of the record details view, in order (the resource's own fields only). */
  show: readonly string[]
  /** The details fields as declared, related columns included (ADR 062); see `listColumns`. */
  showColumns?: readonly string[]
  /**
   * Field keys returned by reads and the API.
   * @default the keys of `list` and `show`
   */
  serialize?: readonly string[]
  /** Field keys that need permission level 1 or more to see or write. */
  hidden?: readonly string[]
  /**
   * Fields that name a record wherever it is referenced: relation cells and pickers,
   * "My tasks" and the approvals inbox. Joined with « · ».
   * @default the first sequence field and the first text field in `list`
   */
  title?: readonly string[]
  /**
   * Operations the resource offers: view, create, update, delete, and submit, cancel and
   * amend on a submittable resource. Role rules still decide who may use each one.
   */
  actions: readonly Action[]
  /**
   * `false` leaves the resource's generic list out of the navigation, for a resource that a
   * designed page of its application (`Module.pages`) already shows. Its routes, API and
   * permissions are unchanged; only the menu entry and the application tab are hidden.
   * @default true
   */
  nav?: boolean
  /**
   * Field combinations that must be unique among live records (a partial unique index
   * `WHERE deleted_at IS NULL`, and `AND doc_status <> 2` on a submittable resource so
   * cancelled documents do not count), for example `[['customerId', 'code']]`. Every key
   * is a stored field, or `orgUnitId` on a scoped resource (a code unique per unit).
   */
  unique?: readonly (readonly string[])[]
  /**
   * Optional: without it, writes are validated by the VineJS validator derived from the
   * fields (see definitionValidator). A given validator replaces the derived one; field
   * constraints are enforced again when values are stored, whatever the validator returns.
   */
  validator?: { validate(data: unknown): Promise<RecordData> }
  /**
   * Printable layouts offered on the record page next to the generic print (ADR 048).
   * Administrators add more in «قوالب الطباعة»; see PrintTemplates.
   */
  printTemplates?: readonly PrintTemplate[]
  /**
   * The record features this resource offers (ADR 063): `comments`, `follow`, `tags`,
   * `assignments`, `history` (field change history), `activity` (the activity panel),
   * `print`, `savedViews`, `import` and `export`. The generated interface shows only these,
   * and the services refuse the others (404 E_FEATURE_DISABLED). Without it the resource
   * offers every feature. The activity log records writes whatever this lists.
   */
  features?: readonly RecordFeature[]
  /**
   * Cancelling a submitted document (#135): `requireReason` refuses a cancel without a
   * reason (422 on the `reason` field); `reasonField` also stores the reason in a declared
   * `string` or `text` field. The reason is always kept with the activity entry.
   */
  cancel?: { reasonField?: string; requireReason?: boolean }
  /** Functions called inside the write transaction, before and after a record is stored. */
  hooks?: {
    beforeSave?: (record: RecordData, context: HookContext) => Promise<void>
    afterSave?: (record: RecordData, context: HookContext) => Promise<void>
    /** Before a soft delete (single, inline or bulk); throwing refuses it. */
    beforeDelete?: (record: RecordData, context: LifecycleHookContext) => Promise<void>
    /** Before a soft-deleted record is restored; throwing refuses it. */
    beforeRestore?: (record: RecordData, context: LifecycleHookContext) => Promise<void>
  }
}
/** What a hook receives: the write transaction, the acting user's id and the action. */
export type HookContext = {
  trx: Knex.Transaction
  userId: number
  action: Action
  /** The stored record before this write (locked in `trx`); null on create. */
  existing: RecordData | null
  /**
   * Field keys whose value differs from `existing`: in beforeSave the record as submitted
   * and merged so far, in afterSave the stored result. On create, every field given a value.
   */
  changes: string[]
  /** True for module-code writes (systemSave, rehome), false for a user's write. */
  system: boolean
  /** The reason module code gave (systemSave `reason`), when any. */
  reason?: string
}
/**
 * What beforeDelete and beforeRestore receive: the HookContext shape, with `existing` the
 * stored record (locked in `trx`) and `changes` empty.
 */
export type LifecycleHookContext = Omit<HookContext, 'action'> & { action: 'delete' | 'restore' }
/** A changeable list value a module needs before its records can be saved. */
export type ModuleLookup = {
  /** The stored value. */
  key: string
  /** Display label. */
  label: Label
  /** Position in the lookup's list. */
  sort?: number
}
/** A role a module ships; its rules go through the same validation as the roles screen. */
export type ModuleRole = {
  /** Stable key that workflows address ({ role: key }); see roles.key. */
  key: string
  /** Arabic display name; administrators may rename it later. */
  name: string
  /**
   * Permission level of the role's holders (compared with Field.permissionLevel).
   * @default 0
   */
  permissionLevel?: number
  /**
   * Role rules: `subject` is a resource name or 'all', `fields` limits a rule to those
   * fields, `conditions` to matching records and `inverted` makes it a denial.
   */
  rules: readonly {
    subject: string
    action: string
    inverted?: boolean
    conditions?: Conditions | null
    fields?: string[] | null
  }[]
}
/**
 * A designed page of an application (#217): a route the project serves itself, shown as a
 * tab of its application. The resource and action decide who sees the tab; the route's own
 * authorization still decides who may open it.
 */
export type ModulePage = {
  /** Stable within the application: a lower-case letter, then lower-case letters, digits and `_`. */
  key: string
  /** The tab text. */
  label: Label
  /**
   * The page's address: `/<module>` or beneath it, without parameters, for example
   * `/suppliers/reviews`. Addresses beneath it (`/suppliers/reviews/7`) belong to the same tab.
   */
  route: string
  /** The resource whose permission shows the tab: its module or one it depends on. */
  resource: string
  /**
   * The action on `resource` the viewer must hold, one the resource offers.
   * @default 'view'
   */
  action?: Action
  /** An icon key of the project-owned page icon map (`components/page_icons.ts`). */
  icon?: string
}
/** A shortcut from one application to another (#239). */
export type ModuleLink = {
  /** The target application's module name. */
  module: string
  /** One of its tabs, by page key or resource name; the application's first tab by default. */
  tab?: string
  /** The link text; the target tab's label, or the target application's, by default. */
  label?: Label
}
/**
 * A declared organization unit type (ADR 057 §1). `key` is what `org_units.type` stores.
 * `parents` lists the types a unit of this type may sit under, `null` for a root; omitted,
 * any parent and the root are allowed.
 */
export type OrgUnitType = {
  key: string
  label: Label
  parents?: readonly (string | null)[]
}
/** One application of a system, exported by `app/modules/<name>/module.ts`. */
export type Module = {
  /** Module (application) name: its folder under app/modules. */
  name: string
  /**
   * An example module that `adula:module:remove` may unregister and archive (its tables are kept).
   * @default false
   */
  reference?: boolean
  /** The application's menu group label. */
  label: Label
  /** Names of the modules whose resources this module's relations may reference. */
  dependsOn: readonly string[]
  /** The module's resource definitions. */
  resources: readonly Resource[]
  /**
   * Designed pages, shown as the application's first tabs in this order, before the lists of
   * its resources (#217). Each route lies under `/<name>`.
   */
  pages?: readonly ModulePage[]
  /**
   * The order of the application's tabs, by page key and resource name, so pages and resource
   * lists may interleave (#217). Tabs it does not name follow in the default order: pages,
   * then resource lists.
   */
  tabs?: readonly string[]
  /**
   * Shortcuts to other applications, declared by the application that benefits (#239). Each
   * shows at the end of the application's tab row when the user may open its target.
   */
  links?: readonly ModuleLink[]
  /**
   * The system's organization unit types (ADR 057 §1). Exactly one module, the system's
   * organization application, may declare them; without any, types stay free text.
   */
  orgUnitTypes?: readonly OrgUnitType[]
  /**
   * Where a unit code is unique (ADR 057 §3): `'system'`, one code names one unit in the whole
   * system (the default), or `'type'`, one per unit type. Declared by the module that declares
   * `orgUnitTypes`.
   */
  orgUnitCode?: { unique: 'system' | 'type' }
  /** Versioned workflows of this module's submittable resources (phase 4). */
  workflows?: readonly WorkflowDefinition[]
  /**
   * Lookup rows by group. adula:install inserts missing rows and never changes or
   * removes existing ones, so administrator edits survive upgrades.
   */
  lookups?: Readonly<Record<string, readonly ModuleLookup[]>>
  /**
   * Roles created by adula:install when no role has their key yet. An existing role
   * is never modified, so administrators own every role after installation.
   */
  defaultRoles?: readonly ModuleRole[]
}
export type ResourceInput<F extends Record<string, Field>> = Omit<
  Resource,
  'fields' | 'list' | 'form' | 'show' | 'hidden' | 'serialize' | 'title' | 'unique'
> & {
  fields: F
  unique?: readonly (readonly ((keyof F & string) | 'orgUnitId')[])[]
  /** Own field keys, or related columns `'<belongsTo>.<field>'` (ADR 062). */
  list: readonly ((keyof F & string) | `${keyof F & string}.${string}`)[]
  form: readonly (keyof F & string)[]
  show: readonly ((keyof F & string) | `${keyof F & string}.${string}`)[]
  hidden?: readonly (keyof F & string)[]
  serialize?: readonly (keyof F & string)[]
  title?: readonly (keyof F & string)[]
}
