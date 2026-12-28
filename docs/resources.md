# Resource definitions

A resource is one `defineResource({ … })` file under `app/modules/<module>/resources/`. The
definition is the source of truth ([ADR 045](decisions/045-definition-as-source-of-truth.md)):
its fields decide the table columns, the validation of every write, the generated forms and
pages, the API document and the authorization schema. There is no separate validator, model
or snapshot to keep in step.

## Workflow

1. `node ace adula:resource <name> --module=<module>` writes the definition, its
   create-migration and a security contract test (`tests/functional/<name>.spec.ts`).
   `--validator` also writes a VineJS validator file and `--model` a Lucid model and factory,
   for code of your own; AdulaJS reads neither.
2. Fill the labels and fields, then `node ace migration:run`. The create-migration embeds
   the definition as it was scaffolded.
3. After adding fields, unique combinations or manyToMany links to a table that already
   exists, run `node ace adula:resource:migration <name>`. It compares the definition with
   the live database and writes `<module migrations>/<timestamp>_alter_<name>.ts`, an
   additive migration that embeds only the missing pieces and applies them with
   `alterResourceTable(db, name, addition)`. Review it, then `node ace migration:run`. A
   column added to a table that may hold rows is `NOT NULL` only when the field has a
   default; a column whose type differs is reported and never changed automatically (write
   an expand/contract migration by hand). Making an existing field `searchable` also needs
   a hand-written migration: the generated search vector is not changed. The migration
   also applies two relaxing changes: `dropNotNull` removes `NOT NULL` from a column the
   definition now lets be empty (for example a required field that gained `visibleWhen`;
   until then saving it hidden is 422 `E_NOT_NULL`), and `recreateUnique` drops and
   recreates, in the same migration, a unique index of a submittable table that still
   counts cancelled documents. `NOT NULL` is never added to an existing column. A resource
   that gained `version: true` gets its `version` column in the same migration
   (`addVersion: true`: `version integer NOT NULL DEFAULT 1`, so existing rows start at
   version 1; a hand-written migration may use the same key); another missing standard column, such as `org_unit_id`, is
   reported and the command exits 1, because no default can supply it.
4. `node ace adula:doctor` runs the `resources.schema` check: for every registered resource
   it reports a missing table, missing columns, different column types, `NOT NULL` columns
   the definition lets be empty, missing unique indexes, unique indexes that still count
   cancelled documents and missing join tables, and names the `adula:resource:migration`
   command to run.

`node ace adula:resource:snapshot <name>` is deprecated. It still rewrites a pending
create-migration from the current definition and prints a notice pointing to
`adula:resource:migration`; the `resources.snapshots` doctor check is unchanged (the
snapshot records `visibleWhen`, the resolved `precision`/`scale` and the `group` of
lookup fields). When a `belongsTo` or `manyToMany` field links a table whose
create-migration runs later (whose foreign key would fail on a fresh database), the
command keeps that field, and any composite `unique` key naming it, out of the
create-migration and writes it to a deferred migration
`<timestamp of the latest target create-migration>_link_<name>` in that target's folder, so it runs
right after the target table is created whatever the folder order. It warns for each
deferred field, and `migration:run` succeeds without editing the files. The deferred
migration adds the columns with `alterResourceTable`, then sets NOT NULL on required
ones. Self-references and tables created earlier or by hand stay in the
create-migration. A cycle (A links B and B links A) needs nothing more: only the
relation of the create-migration that runs first is deferred. Running the command again
rewrites the pending deferred migration, or empties it when nothing is deferred any
more; the `resources.snapshots` check counts the deferred fields as part of the table.

## Example

```ts
import { defineResource } from 'adula'

export default defineResource({
  name: 'suppliers',
  label: { ar: 'الموردون' },
  recordLabel: { ar: 'مورد' },
  scoped: true,
  fields: {
    code: { type: 'string', label: { ar: 'رمز المورد' }, required: true, pattern: 'SUP-\\d{4}' },
    name: { type: 'string', label: { ar: 'اسم المورد' }, required: true, min: 2, max: 120 },
    email: { type: 'email', label: { ar: 'البريد الإلكتروني' } },
    kind: {
      type: 'enum',
      label: { ar: 'نوع المورد' },
      required: true,
      default: 'local',
      options: [
        { value: 'local', label: { ar: 'محلي' } },
        { value: 'international', label: { ar: 'دولي' } },
      ],
    },
    commercialRegister: {
      type: 'string',
      label: { ar: 'السجل التجاري' },
      required: true,
      pattern: '\\d{10}',
      visibleWhen: { kind: 'local' },
    },
    discountRate: { type: 'percent', label: { ar: 'نسبة الخصم' }, min: 0, max: 100, default: '0.00' },
    categories: { type: 'manyToMany', resource: 'supply_categories', label: { ar: 'فئات التوريد' } },
  },
  unique: [['orgUnitId', 'code']],
  list: ['code', 'name', 'kind'],
  form: ['code', 'name', 'kind', 'commercialRegister', 'email', 'discountRate', 'categories'],
  show: ['code', 'name', 'kind', 'commercialRegister', 'email', 'discountRate', 'categories'],
  actions: ['view', 'create', 'update', 'delete'],
})
```

The test fixture `apps/reference/tests/fixtures/modules/suppliers` uses every field type
below and is exercised by `apps/reference/tests/functional/field_types.spec.ts`.

## Field reference

### Field types

| Type | Column | Value on the wire | Type-specific props | List filter (`filters[key]=v`) |
|---|---|---|---|---|
| `string` | varchar(255) | trimmed string | `min`, `max` (length), `pattern`, `format: 'email' \| 'url' \| 'phone'` | equality |
| `text` | text | string (not trimmed) | `min`, `max`, `pattern` | equality |
| `email` | varchar(254) | trimmed, lower-case address | `min`, `max`, `pattern` | equality (normalized) |
| `phone` | varchar(32) | `+?digits`, 7 to 15 digits, e.g. `+966551234567`; input may contain spaces, `-`, `.`, `()` and Arabic-Indic digits | `min`, `max`, `pattern` | equality (normalized) |
| `url` | varchar(2048) | absolute `http://` or `https://` URL; `javascript:`, `data:` and relative URLs are refused | `min`, `max`, `pattern` | equality |
| `integer` | integer | number | `min`, `max`, `display: 'plain'` (shown without digit grouping: 12345, not 12,345) | equality |
| `money` | bigint | integer string of minor units, e.g. `"150000"` | `min`, `max` in minor units (string or safe integer) | equality |
| `decimal` | numeric(precision, scale) | decimal string with exactly `scale` digits, e.g. `"12.50"`; numbers and shorter strings are accepted and normalized. A JSON number of magnitude `Number.MAX_SAFE_INTEGER` or more, or with more than 15 significant digits, is refused (422 `unsafeNumber`): send such values as strings | `precision` (default 18, 1 to 1000), `scale` (default 2, 0 to precision), `min`, `max` | equality |
| `percent` | numeric(precision, scale) | like decimal; `"12.50"` means 12.5 % | as decimal, defaults precision 7 and scale 2 | equality |
| `boolean` | boolean | boolean | | equality |
| `date` | date | `YYYY-MM-DD` | `min`, `max` (a date or `'today'`) | equality |
| `datetime` | timestamptz | UTC ISO string with milliseconds | `min`, `max` (a timestamp, `'today'` or `'now'`) | equality |
| `json` | jsonb | JSON value | | none |
| `enum` | varchar(255) | one option `value` | `options` (required) | equality |
| `multiSelect` | jsonb | distinct option values in `options` order | `options` (required), `min`, `max` (count) | contains the value; `null` = empty |
| `lookup` | varchar(255) | a key of the lookup group | `group` (required) | equality |
| `belongsTo` | integer foreign key (restrict) | target id | `resource` (required), `choices` | equality |
| `user` | integer foreign key to users (restrict) | user id; readers see `{ id, fullName }` | | equality |
| `orgUnit` | integer foreign key to org_units (restrict) | unit id; readers see `{ id, name, code, _title }` | `types` (declared unit type keys) | equality |
| `attachment` | integer (attachments row) | attachment id | `accept` (extensions or `'any'`), `maxSize` (default `'20mb'`) | equality |
| `attachment` with `multiple: true` | jsonb array of attachment ids | ids in display order, `[]` when none; readers see summaries in that order | `max` (1 to 100, default 10), `accept` and `maxSize` per file | has files / no files (`{ empty }`) |
| `hasMany` | none (child resource) | child rows | `resource`, `foreignKey` (required), `inline` | none |
| `manyToMany` | none: join table | ascending array of linked ids, `[]` when none | `resource` (required), `table` | has the target id; `null` = no links |

`options` is a list of `{ value: string; label: Label }`, values unique and at most 255
characters. Option labels follow the same rules as field labels: `ar` required, other
languages optional.

`pattern` is a regular expression source matched against the whole (trimmed) value: it is
wrapped in `^(?:…)$`, so `'\\d{10}'` means exactly ten digits. Text lengths are capped by
the column (255 for string, 254 for email, 32 for phone, 2048 for url); a longer value is
refused with 422 instead of a database error.

### orgUnit fields

An `orgUnit` field points at an organization unit itself, never at its profile or another
application's table, for example a leave request's facility:
`facility: { type: 'orgUnit', types: ['facility'], label: { ar: 'المنشأة' } }` (ADR 057 §4).
Its column is an indexed integer foreign key to `org_units` with `ON DELETE RESTRICT`.

* The picker (`GET /resources/:r/options/:field`) lists the units inside the actor's
  organization scope of the `types` given, labelled with name, code and the names of their
  ancestors, and searches by name or code.
* Every write that creates or changes the value checks that the unit exists, has an allowed
  type and lies in the actor's scope, or refuses it with 422 `E_ORG_UNIT_VALUE`. `systemSave`
  skips the scope check, never the type check. An unchanged value is not checked again.
* Lists, details, exports and print show the unit's name with its code.
* CSV import matches the unit by its code, case-insensitively. With
  `orgUnitCode: { unique: 'type' }` the column is importable only when the field names exactly
  one type.
* A unit that a value points at, in a deleted record too, is not deleted (409
  `E_ORG_HAS_REFERENCES`, naming the resource), and is not retyped to a type the field refuses.
* `types` keys must be declared unit types, checked at boot.

### Inherited unit (`scope`)

A scoped record may take its organization unit from a parent instead of the form
(ADR 029). `scope: { from }` copies the unit of a required belongsTo parent. With `or` and
`fallback`, the unit comes from the narrowest of several optional parents (#132):

```ts
export default defineResource({
  name: 'supplier_visits',
  scoped: true,
  scope: { from: 'supplierId', or: ['categoryId'], fallback: 'root' },
  fields: {
    supplierId: { type: 'belongsTo', resource: 'suppliers', label: { ar: 'المورد' } },
    categoryId: { type: 'belongsTo', resource: 'supply_categories', label: { ar: 'فئة التوريد' } },
    purpose: { type: 'string', required: true, label: { ar: 'الغرض من الزيارة' } },
  },
  // ...
})
```

* The first non-empty parent, `from` then `or` in declared order, decides the unit before
  any authorization: here the supplier's unit, else the category's.
* With no parent, `fallback: 'root'` places the record in the single root unit. Without a
  fallback, or when the root lies outside the writer's scope, the write is a 422 on `from`.
* The writer must be able to view the deciding parent; a missing or hidden one is a 422 on
  that field. An update that keeps the same deciding parent keeps the stored unit (#130), and
  a parent that newly decides, such as the category once the supplier is cleared, is checked.
  `beforeSave` may change a parent, and the unit follows it.
* The client never sends `orgUnitId` (422 `E_FIELD_NOT_WRITABLE`). `editor()` returns
  `scopeFrom` and no `orgUnits`, so the form shows no «الوحدة التنظيمية» picker.
* With `or` or `fallback`, `from` may be an optional belongsTo; without them it stays
  required, and existing `scope: { from }` declarations behave as before.
* Boot refuses an `or` field that is not a belongsTo, one that repeats `from` or another
  entry, an empty `or`, a parent resource that is not scoped, a `fallback` other than
  `'root'`, and `or` or `fallback` on an `orgUnitProfile`.

`422 E_SCOPE_ROOT` answers a record that falls back to the root when the structure has no
single root, with one of two messages:

| Structure | Message |
|---|---|
| Several root units | «يوجد أكثر من وحدة جذر في الهيكل التنظيمي، لذلك يحتاج السجل إلى سجل أب يحدد وحدته» |
| No root unit | «لا توجد وحدة جذر في الهيكل التنظيمي، لذلك يحتاج السجل إلى سجل أب يحدد وحدته» |

When a parent moves to another unit, its children do not move by themselves. A listener on
each parent's `updated` event calls `ResourceService.rehome('<parent resource>', id)`, which
moves only the records that parent decides: for an `or` parent, those whose earlier parents
are empty. It is idempotent and skips role rules. `rehome` answers 404 for a deleted parent,
so the listener checks the parent first; otherwise a late or replayed event would retry
forever:

```ts
const follow = (resource: 'suppliers' | 'supply_categories'): Listener => ({
  name: `suppliers.rehome_${resource}_children`,
  event: `suppliers.${resource}.updated`,
  async handle(event, trx) {
    const id = Number(event.payload.id)
    if (!Number.isSafeInteger(id) || id <= 0) return
    // A deleted parent has nothing left to move.
    if (!(await trx(resource).where('id', id).whereNull('deleted_at').first('id'))) return
    const actorId = Number(event.payload.actorId)
    await adula().resources.rehome(resource, id, {
      actorId: Number.isSafeInteger(actorId) && actorId > 0 ? actorId : null,
      trx,
      reason: 'suppliers.parent_moved',
    })
  },
})
```

A role that may create or update such a child needs `view` on every listed parent. The
`adula:doctor` check `roles.scope_parents` warns for each parent a writing role cannot view,
and the roles screen uses the same check (#149): `GET /admin/roles/:id` returns `warnings`,
the role page shows «صلاحيات الدور غير مكتملة» with one line per child and parent, for
example «يستطيع الدور إنشاء «تقييمات الموردين» أو تعديلها، لكن ليس له «عرض» على «الموردون».».
The warning goes away once the parent is granted. Saving or removing a rule keeps the plain
message («تم حفظ القاعدة»): the warning shows only in the role page's alert, and JSON rule
writes return `warnings` beside `data`. Deny rules never count as a grant, and conditions are not
inspected.

### belongsTo choices

`choices: { where }` limits which viewable targets a `belongsTo` field may newly link, for
example only active catalog items while older records keep a retired one:

```ts
item: {
  type: 'belongsTo',
  resource: 'items',
  required: true,
  choices: { where: { active: true } },
  label: { ar: 'الصنف' },
},
```

`where` takes role-rule conditions on the target's fields (`$eq`, `$ne`, `$in`, `$lt`,
`$gt`, `$like`, and `'$actor.id'` on its user, `createdBy` and `updatedBy` fields); the
registry refuses unknown fields, mistyped operands and `orgPath`. The form options
(`editor().options` and `GET /resources/:r/options/:field`) list matching targets only, and
the single-choice preselection counts only them. A user's create, update that changes the
value, or amended copy of a cancelled document that links a target outside them is refused
with 422 `E_VALIDATION_ERROR` on the field (`errors: [{ field, rule: 'choice' }]`). Module
code (`systemSave`) and CSV/Excel imports may keep a link outside the choices, so imported
records arrive as they were. An unchanged value is never re-checked, so a record already
linked to a target that no longer matches still saves, and its edit form keeps showing that
target. List filters, reads and the target's own list are not limited.

### Related columns

`list` and `show` may name one field of a linked record across one `belongsTo`:
`list: ['employee', 'employee.jobTitle']` (ADR 062). The value shows only when the reader may
view that linked record and field under the linked resource's own rules, relation conditions
and organization scope; otherwise the row carries no key and pages show «غير متاح», the same
for a hidden record and a missing one. The values load with the related rows, one query per
relation. The target field must be one the target itself shows (its `serialize`, or `list` and
`show`) and of a type that displays without another lookup (string, text, email, phone, url,
integer, decimal, money, percent, date, datetime, boolean or enum). Related columns cannot be
sorted, filtered or searched. `resource.list` and `resource.show` keep the own field keys;
the declared order is in `listColumns` and `showColumns`.

### Related records

A `belongsTo` field may declare `related: { label }`: the target's record dialog then lists the
newest ten records of this resource that link to it, under that label (ADR 060). The
declaration stays on the dependent resource, so a module adds a section to another module's
resource without changing it.

```ts
supplierId: {
  type: 'belongsTo',
  resource: 'suppliers',
  related: { label: { ar: 'التقييمات', en: 'Evaluations' } },
}
```

The section is the dependent's own list for the actor, filtered by `related: { field, id }`
(`?related[supplierId]=5` on the list route and the export): rules, relation conditions and the
organization scope apply as on the list, and a section the actor cannot list is not sent.
A row opens its record in the same dialog over the list, which closes back to that list.
«عرض الكل» opens that filtered list and «إضافة سجل» the create form with the link filled in
(`?defaults[supplierId]=5&return=related`), which returns to the supplier after saving; the
return target is built from the field, never read from the address. A parent the actor cannot view and one that does not exist both
answer 404 with the same body. `details()` and `record()` return the sections as
`relatedRecords`. A `related` link that repeats an inline `hasMany` of the target over the same
foreign key is refused at registration.

### Per-request defaults and date limits

A default fixed in the definition is decided when the definition loads. `default: 'today'` on
a date field, and a function default, are evaluated for each create and each create form
instead, with the user creating the record and the system's day:

```ts
reportedOn: {
  type: 'date',
  required: true,
  default: 'today',
  max: 'today', // never in the future
  label: { ar: 'تاريخ البلاغ' },
},
followUpOn: {
  type: 'date',
  min: 'today',
  default: ({ today }) => addDays(today, 7),
  label: { ar: 'موعد المتابعة' },
},
```

The function receives `{ actor, today, timeZone }` and may be async; its value must be a valid
value of the field (a create form whose function returns one fails with an error naming the
field). Neither has a column default, and the schema snapshot leaves them out.

`min` and `max` on `date` and `datetime` take a canonical value (`'2026-01-01'`, or a UTC
timestamp with milliseconds) or a relative token: `'today'` (on a datetime, the start of today
as `min` and its last millisecond as `max`) and, on datetime, `'now'`. A user's save checks
them after the hooks; module code's `systemSave` and CSV/Excel imports bring dates as they
were. A static limit holds for every value. A relative one is checked when a record is
created (an amended copy of a cancelled document included) and when the value changes, so an
unchanged older value never blocks an edit. A value outside a limit is 422
`E_VALIDATION_ERROR` on the field (rule `date.afterOrEqual` or `date.beforeOrEqual`); the
message shows the limit in the configured calendar and digits, a datetime in the system time
zone. The editor sends the limits resolved for today, and the date picker disables the days
outside them, except the record's own stored value on edit.

`today` is the calendar day in the system time zone: pass it as
`new ResourceService(db, registry, { timeZone })` (an IANA name, UTC by default). New systems
pass `adulaConfig.timeZone` in `app/services/adula.ts`.

A `manyToMany` field stores no column. Its join table is `table`, or
`<owner table>_<field key in snake_case>`, with the columns `<owner>_id` and `<target>_id`
(`related_id` when a resource links itself), both foreign keys `RESTRICT`, primary key on the
pair and an index on the target. `joinTable(owner, key, field)` returns those names. A write
replaces the whole list (at most 500 ids) and the server syncs it by difference inside the
record's transaction; every newly linked record must be live and viewable by the actor
(scope and role rules), checked with one query per field: 422 naming the field when any of
them is not. Links kept unchanged are not re-checked. A `belongsTo` value (and the parent of
`scope: { from }`) is checked the same way, only when it is new or changed: a missing,
deleted or unviewable record is 422 naming the field, so a record whose parent was deleted
or moved out of the writer's scope still saves its other fields. A user write of a scoped
resource without `scope` and without `orgUnitId` is 422 «الوحدة التنظيمية مطلوبة», and a new unit that does not
exist or lies outside the writer's scope is 422 naming `orgUnitId`. These are validation
errors (`E_VALIDATION_ERROR`, `errors: [{ field, message, rule }]` for JSON clients) like
any other field error. Amend-by-copy links the same records, on the document and
on its copied inline lines (a line's links are copied only when the actor may create that
field, like its other values).

An `attachment` field stores the id of a file uploaded beforehand with
`POST /attachments` (`file`, `resource`, `field`, or a module's upload `grant`). With
`multiple: true` it stores the ordered ids of up to `max` files; `accept` and `maxSize`
apply to each file, a duplicate or an extra file is refused with 422, and `required`
means at least one file. A write binds every new id to the record (only its uploader may,
for this field only, and an upload made under a grant only for the granted record) and
releases removed ids; reordering only rewrites the order. Switching an existing field
between one file and several is a column type change the schema diff reports but never
applies. Uploads never bound to a record are pruned after a day, file by file.
`GET /attachments/:id` downloads a file for a user who can show the record and read the
field (organization scope included), otherwise 404. `?preview=1` serves png, jpg, gif,
webp, pdf and txt inline (when the extension and stored type agree) with `nosniff` and a
script-free CSP; SVG, HTML and other types always download. A system that does not want
PDFs shown in the browser sets `attachments: { pdfPreview: false }` in `config/adula.ts`:
PDFs then only download. Summaries carry `preview: 'image' | 'pdf' | 'text' | null`
(optional; missing means null) for the preview Dialog. Export lists file
names joined with «، »; import does not accept attachment columns. See ADR 047.

### Common field props

| Prop | Meaning |
|---|---|
| `label` | Required `Label` (`{ ar, en?, … }`). |
| `required` | A value is needed (at least one for multiSelect and manyToMany). The column is `NOT NULL` unless the field has `visibleWhen`; optional fields are nullable columns. A column created `NOT NULL` before `visibleWhen` was added keeps the constraint until `adula:resource:migration` drops it (the doctor reports it); meanwhile a save that hides the field is 422 `E_NOT_NULL` naming the field. |
| `default` | Applied on create when the input omits the key (before validation), prefilled in the create form (`editor.defaults`) and the column default for scalar types. Must be a canonical value of the type (`'0.00'` for a scale-2 percent); an array only for multiSelect. Not allowed on belongsTo, user, attachment, json, hasMany, manyToMany or sequence fields. A default is the definition's value, not a field write by the actor. `'today'` on a date field, or a function `({ actor, today, timeZone }) => value` (may be async), is evaluated per request instead: see [Per-request defaults and date limits](#per-request-defaults-and-date-limits). |
| `visibleWhen` | `{ sibling: value \| value[] }`: the field applies only while every named sibling equals the value or one of the listed values (a multiSelect sibling must contain it; `null` matches an empty value, and for a multiSelect sibling no selection). A field whose sibling is itself hidden is evaluated with that sibling cleared, repeated until stable, on the server and in the generated form (inline rows included). Each value must be a canonical value of the controlling field (`'12.50'` for a scale-2 decimal, an option value for enum and multiSelect), checked by `defineResource`; the server makes the record's value canonical before comparing. While the field does not apply the form hides it, `required` is not enforced and the server stores null (an empty list for manyToMany) on create and on update, whatever was submitted, except that an update keeps the stored value or links of a field the actor may not write. Siblings must exist and cannot be hasMany, manyToMany, json or attachment. |
| `unique` | Partial unique index over live rows (`WHERE deleted_at IS NULL`). On a submittable resource cancelled documents do not count (`AND doc_status <> 2`), so an amended copy keeps the value of its cancelled original. `unique: { ignoreCase: true }` (string, text, email, url, phone) indexes `lower(column)` instead, so `AB-1` and `ab-1` are a 409 `E_DUPLICATE`; the stored value keeps its letters and upsert imports match without case. Arabic has no letter case: Arabic values are compared exactly (hamza forms, tā' marbūṭa and diacritics are not folded). `lower()` follows the database's `LC_CTYPE`; a `C` locale folds ASCII letters only. On an existing table `adula:resource:migration` adds the index (`uniqueIgnoreCase`); it stops with the values to resolve while live rows already differ only by case. |
| `sortable` | Allowed in `sort`. Not on multiSelect, manyToMany or hasMany. |
| `searchable` | Part of the generated full-text vector. Only string, text, email, url, phone, enum and lookup. |
| `filterable` | Offered as a list filter. |
| `permissionLevel` | Field-level access level for role rules. |
| `sequence` | Numbering sequence key; the value is assigned on create and users cannot write it (422 `E_FIELD_NOT_WRITABLE`). Module code may keep a number an earlier system issued: `systemSave(name, { number: 'OLD-17' }, undefined, { actorId, reason })` stores it when no other record of the resource holds it, deleted or cancelled ones included (409 `E_DUPLICATE`); without `reason` it is 422 `E_FIELD_NOT_WRITABLE`. A kept number written in the sequence's own format moves its counter past it, so it is never issued again. |
| `sequenceFormat` | The pattern of the numbers `sequence` issues: literal text, `{YYYY}` for the year and exactly one counter `{0000}` padded to that many digits (longer numbers keep every digit). `'ORD-{YYYY}-{0000}'` issues ORD-2026-0001, and a format with `{YYYY}` restarts its counter each year (the sequences row `ORD.2026`). The year follows the `ResourceService` `timeZone` option (the starter passes `config/adula.ts` `timeZone`; default UTC). Without it the format is `<key>-{000000}` (ORD-000042), as before. Fields sharing a key must share the format. |
| `column` | Column name when it is not the snake_case key. |

multiSelect, manyToMany and hasMany fields cannot be `unique`, `sortable` or `searchable`,
and role rule conditions cannot use them. Role rule conditions ($eq, $ne, $in, $lt, $gt,
$like; there is no $gte or $lte) on decimal and percent fields take canonical decimal strings
with exactly `scale` decimals and compare numerically; ordered rules ($lt, $gt), like money
ones, need `buildAbility(rules, registry.all())` so the field schemas are known. CSV import
reads decimal and percent cells with thousands grouping (`1,234.5`) and the Arabic decimal
point (`٫`); a comma as the decimal point (`12,5`) is refused. CSV import does not map multiSelect or
manyToMany yet.

A role rule condition may cross one `belongsTo` level to a field of the linked record (ADR 059):
`{ 'plan.clinician': '$actor.id' }` grants the sessions of the plans assigned to the user, and
`{ 'employee.facility': 'KHN' }` the leave records of one facility's employees, without copying the
plan's clinician or the employee's facility into the record. The path is `<belongsTo key>.<target
field>`; the target field may be any field that accepts conditions there, `id`, `createdBy` and
`updatedBy`, and `orgUnitId`, `docStatus` or `version` where the target has them. `'$actor.id'`
works when the target field is a user field, `createdBy` or `updatedBy`. Lists and counts test it in
SQL as `EXISTS` over the target table (the belongsTo field's `column`, `deleted_at IS NULL`); record
checks read the same live record (`loadRelated`), with the same result. A link that is empty, missing
or soft-deleted matches no predicate, `$ne` and `null` included; for that reason an inverted (deny)
rule cannot use a relation path. Paths deeper than one level, a first segment that is not a belongsTo field, an
unknown target field or `orgPath` are refused when the role is saved (422 `E_RULE_CONDITIONS`) or when
a module shipping the role is registered. The role screen offers each such path as «الخطة › الطبيب».

`'$role.unit'` (`ROLE_UNIT`, ADR 064) names the organization unit a role is assigned at, with its
descendants. A role assigned at several units, with `{ 'parent.unit': '$role.unit' }` on a
resource whose belongsTo `parent` links to records with an `orgUnit` field `unit`, acts in each
unit on the records whose parent lies there: one role instead of one per unit, and no copy of
the unit on the record. It is accepted on `orgUnit` fields, of the
resource or across one belongsTo level, alone (`'$role.unit'` or `{ $eq: '$role.unit' }`) and in
allow rules only. When the actor loads, each unit assignment replaces it with
`{ $in: [the unit and its descendants] }`, so SQL and record checks compare plain ids, and a unit
added under the assignment joins at once (every structure change refreshes permissions). The rule
then applies to a resource that is not `scoped` as well; on a scoped one the organization scope is
still added. A deployment-wide assignment names no unit, so its rule grants nothing.
Field choices (`choices.where`) and `aggregate()` conditions stay on the resource's own fields. Module
code that calls `canRecord` on records it read itself passes them through `loadRelated(db, resource,
records, ability)` first; an unloaded or stale link makes the check throw rather than answer.

### Resource options

| Option | Meaning |
|---|---|
| `name` | Table name: lower-case letters, digits and `_`. |
| `label`, `recordLabel`, `createLabel` | List heading (plural), record noun («إضافة مورد»), full create-button text. |
| `scoped` | Required. `true` adds `org_unit_id` and organizational scope. `scope: { from, or?, fallback? }` takes the unit from a parent; see [Inherited unit](#inherited-unit-scope). |
| `fields`, `list`, `form`, `show`, `serialize`, `hidden`, `title` | Field definitions and the keys each surface uses. `title` names the record in relations, pickers, tasks and approvals. |
| `defaultSort` | The list's order when the user has chosen none, for example `{ field: 'code', direction: 'asc' }` (`id` or a sortable field; ascending unless given; ties by id in the same direction). Without it, lists, exports and the API list show the newest first: `created_at` descending, then `id` descending. A sort the user picks always wins. |
| `unique` | Composite unique combinations, for example `[['orgUnitId', 'code']]`: a partial unique index over live rows (not cancelled documents on a submittable resource) per combination that treats NULLs as equal (`NULLS NOT DISTINCT`: two rows with the same code and both empty in another member conflict). Adding a combination with `adula:resource:migration` fails while live rows already repeat it, null members included: correct those rows first. Each needs two or more distinct stored fields; `orgUnitId` is allowed on a scoped resource (a code unique per unit). |
| `orgUnitProfile` | `{ types? }`: the resource is an application's profile of an organization unit, one live record per unit, its unit fixed after create; structural keys (`name`, `type`, `code`, `parent` …) are refused. See [Unit profiles](applications.md#unit-profiles). |
| `personProfile` | `true`: the resource is an application's profile of a person, with a required `person` user field, one live record per person, the person fixed after create; identity keys (`name`, `fullName`, `email`, `password`, `phone`, `disabledAt`) are refused. See [Person profiles](applications.md#person-profiles). |
| `submittable`, `version` | Draft/submit/cancel/amend-by-copy; optimistic versions (default with submittable). |
| `actions` | `view`, `create`, `update`, `delete`, and `submit`, `cancel`, `amend` when submittable. |
| `cancel` | On a submittable resource, `{ requireReason: true, reasonField: 'cancelReason' }`: a cancel without `{ reason }` is 422 `E_VALIDATION_ERROR` on the `reason` field (`errors: [{ field: 'reason', message, rule }]`), as is a reason that is not text or is too long; the reason is stored in the named `string` or `text` field (not copied by amend) and shown with the activity entry (only to viewers who may read that field). The resource description carries `requireCancelReason`, so the cancel dialog marks «سبب الإلغاء» required (or optional) and shows a refusal under it. Bulk cancel asks once and stores the same reason with every selected row; a required reason left empty is refused before any row runs. Cancel exists only on submittable resources, so these options apply there only. |
| `hooks` | `beforeSave` / `afterSave`, inside the write transaction; see [Hooks](#hooks). |
| `printTemplates` | Printable layouts offered on the record page; see [Print templates](#print-templates). |
| `validator` | Optional; see below. |
| `model` | Optional and never read: AdulaJS persists through Knex. Keep it if your own code uses the Lucid model. |

`defineResource` refuses invalid definitions with a message naming the field: an invalid
pattern, duplicate option values, a non-canonical default, `visibleWhen` naming an unknown
field or using a non-canonical value, unknown unique keys. `customFields` was removed and is refused.

A unit's type, name, parent and code, and a person's name, e-mail and sign-in, live in core
only. An application references them (`orgUnit`, `orgUnitId`, `user`) and keeps its own data
about them in a unit or person profile; it never copies them, adds a column to `org_units` or
builds its own units or people table (the managed AGENTS rule 22, checked by the schema and
module reviews).

## Validation

Without `validator`, every write is validated by the VineJS validator derived from the
form fields, `definitionValidator(resource)` (compiled once per definition). Its messages
come from the message catalog (Arabic by default): for example `phone`, `decimalScale`,
`decimalPrecision` and `relation`, next to VineJS rules such as `regex`, `minLength`,
`maxLength`, `email`, `url`, `min`, `max` and `in`. Errors are the usual 422
`E_VALIDATION_ERROR` with per-field messages.

To add or tighten rules, extend the derived schema instead of restating the fields (here
`name` gets a stricter rule; the definition still applies when the value is stored):

```ts
import vine from '@vinejs/vine'
import { defineResource, definitionSchema } from 'adula'

const fields = { /* … */ } as const
const base = { fields, form: ['code', 'name'] as const }

export default defineResource({
  // …
  ...base,
  validator: vine.create(
    vine.object({ ...definitionSchema(base), name: vine.string().trim().minLength(3) })
  ),
})
```

A given `validator` replaces the derived one. Whatever it returns, and whatever a
`beforeSave` hook or `systemSave` writes, every stored value is checked again against the
field (length, pattern, format, options, range, decimal scale and precision): a violation
is 422 `E_FIELD_VALUE` with an Arabic message. This also covers records saved before a
constraint existed: after adding `max` or `pattern` to a field, an edit of a row whose value
violates it fails with 422 until the value is corrected. A unique violation, single or composite, is
409 `E_DUPLICATE` with a message naming the fields, for example «هذه القيمة مستخدمة في سجل
آخر: الوحدة التنظيمية، رمز المورد».

`@vinejs/vine` (`^4.0.0`) is a peer dependency of `adula`; every AdonisJS application
already has it.

## Hooks

`hooks.beforeSave(record, context)` runs inside the write transaction after validation and
authorization, before the row is stored; it may change `record`. `hooks.afterSave(saved,
context)` runs after the row, its links and the activity entry are written. Throwing from
either rolls the whole write back. `context` holds:

| Key | Value |
| --- | --- |
| `trx` | The write transaction; read and write other records through it. |
| `userId` | The author (0 for an unattributed `systemSave`). |
| `action` | `create` or `update`. |
| `existing` | The stored record before this write, locked for update; `null` on create. |
| `changes` | Field keys whose value differs from `existing` (before: the merged candidate; after: the stored result). On create, every field given a value. |
| `system` | `true` for `systemSave` and `rehome`, `false` for a user's save. |
| `reason` | The `reason` module code passed to `systemSave`, when any. |

A status transition rule reads `context.existing?.status` and `record.status` without a
query, and a hook that writes another record through `systemSave` can tell its own nested
write (`context.system`) from a user's.

`hooks.beforeDelete(record, context)` runs before a soft delete (single, inline line or
bulk) and `hooks.beforeRestore(record, context)` before a restore, inside the transaction
with the stored record locked. Throwing refuses the action. Their context has the same keys,
with `action` `delete` or `restore`, `existing` the stored record and `changes` empty.

### Deleting and restoring

Deletes are soft (`deleted_at`). A record that live records of any registered resource
still reference through a belongsTo cannot be deleted: the answer is 409
`E_HAS_DEPENDENTS` naming each resource and its count, for example «لا يمكن حذف السجل لأن
سجلات قائمة مرتبطة به: العناصر (2)». Every live dependent refuses the delete, but only
those the user may view are named and counted; the others appear once as «سجلات أخرى»,
with no count. A new belongsTo link locks its target for share, so a concurrent delete waits
for it and then counts it. Delete the dependents first (or let `beforeDelete`
handle them; it runs before the check). Inline lines are part of their document and do not
count. A record whose belongsTo parent is deleted cannot be restored (409
`E_PARENT_DELETED` naming the field): restore the parent first.

## Record features

`features` lists the record features a resource offers (ADR 063). The keys are:

- `comments`, `follow` and `tags`;
- `assignments`;
- `history`: the field change history;
- `activity`: the activity panel;
- `print`, `savedViews`, `import` and `export`.

The generated list and record dialog show only these. The services refuse the others with 404 `E_FEATURE_DISABLED`, whatever route reaches them.

Without `features`, a resource offers all ten. `features: []` offers none. The activity log records every write either way.

```ts
features: ['comments', 'history', 'activity', 'savedViews', 'export'],
```

The domain architect chooses each resource's features by need. For a resource that declares `features`, the Record features column of `docs/domain-model.md` names each one in backticks with its reason, and `adula:doctor` (`domain.model`) checks that the column matches the definition.

## Print templates

`printTemplates` declares printable layouts with the resource (ADR 048). The record page's
«طباعة» dialog offers them next to the generic print and the administrator templates;
`GET /resources/:resource/:id/print?template=<key>` prints one. Adding `&format=pdf` gives a
PDF when `GOTENBERG_URL` is set, and 501 otherwise. A resource without `printTemplates` keeps
the generic print, `default`, which is also used when `?template` is left out.

```ts
import { defineResource } from 'adula'

export default defineResource({
  name: 'invoices',
  label: { ar: 'الفواتير' },
  recordLabel: { ar: 'فاتورة' },
  scoped: true,
  fields: {
    number: { type: 'string', label: { ar: 'رقم الفاتورة' }, required: true },
    issuedAt: { type: 'date', label: { ar: 'تاريخ الإصدار' }, required: true },
    total: { type: 'money', label: { ar: 'الإجمالي' }, required: true },
    items: {
      type: 'hasMany',
      label: { ar: 'البنود' },
      resource: 'invoice_items',
      foreignKey: 'invoiceId',
      inline: true,
    },
  },
  list: ['number', 'issuedAt', 'total'],
  form: ['number', 'issuedAt', 'total', 'items'],
  show: ['number', 'issuedAt', 'total', 'items'],
  actions: ['view', 'create', 'update', 'delete'],
  printTemplates: [
    {
      key: 'tax_invoice',
      label: { ar: 'فاتورة ضريبية', en: 'Tax invoice' },
      paper: 'A4',
      orientation: 'portrait',
      header: 'فاتورة رقم {{field.number}}',
      footer: 'شكرًا لتعاملكم مع {{company}}',
      fields: ['number', 'issuedAt'],
      lines: { items: ['description', 'quantity', 'amount'] },
      totals: [
        { label: { ar: 'إجمالي الكميات' }, lines: 'items', column: 'quantity' },
        { label: { ar: 'الإجمالي' }, field: 'total' },
      ],
    },
  ],
})
```

| Option | Meaning |
|---|---|
| `key` | Stable key for `?template=`: a lower-case letter, then lower-case letters, digits and `_`, at most 64 characters. `default` is refused, and keys are unique within the resource. |
| `label` | Required `Label`, shown in the print dialog. |
| `paper` | `A4` (default), `A5` or `Letter`. |
| `orientation` | `portrait` (default) or `landscape`. |
| `header`, `footer` | Plain text of at most 500 characters with placeholders such as `{{id}}`, `{{company}}` and `{{field.key}}`. No blocks, lines or logo. |
| `fields` | Record fields in print order, not hasMany. |
| `lines` | hasMany field key → the child columns to print. |
| `totals` | `{ label, field }` for a money, integer, decimal or percent field, or `{ label, lines, column }` summing a printed line column of one of those types. |

`defineResource` refuses unknown fields, unknown hasMany groups, an invalid key, paper or
orientation, and non-numeric total fields. Registering the module refuses unknown child
columns and non-numeric line totals.

A template is a layout, not a permission. Printing reads the record as the printing user, so
a field the user may not read stays out of the page and another unit's record is 404, as on
the record page. A hasMany field named in `lines` becomes printable even when the record's
`list` and `show` leave it out; its own rules and each line's organization scope still apply.
A group of more than 1000 lines is refused with 422 `E_PRINT_LINE_LIMIT`, on the generic print
too, so a table or total is never silently cut. Every print records a `printed` activity on
the record.

Administrators add templates without code in «قوالب الطباعة» (`/admin/print-templates`); see
[Print templates](business-features.md#print-templates).
