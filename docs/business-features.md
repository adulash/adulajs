# Business features

How to use AdulaJS's business features in a system and its applications (an application
is a business area such as assets or HR, implemented as a module under `app/modules`).
Every feature is an AdulaJS service plus an additive migration; the reference system
(`apps/reference`) shows the wiring (routes, controllers, pages) that `create-adulajs`
copies into new systems.
All record features call `ResourceService.access`, so they can never reach a
record the user could not open.

## Collaboration around a record

`RecordCollaboration` (`adula().collaboration`) provides comments with mentions,
followers, tags and field history. ResourceShow renders the `record-collaboration`
panel automatically.

- Mentions and follower notifications only reach users who can read the record;
  mentioning anyone else is refused.
- `mentionCandidates(name, id, actor, search, { limit })` (`GET …/:id/mentions`) offers
  only active users who can read the record: ten by default, up to 25 with `limit`. Each
  carries a `detail` of up to two role and two unit names («مدير · المالية»), limited to
  units within the actor's organization scope and roles that are deployment-wide or held
  at those units, so namesakes can be told apart in the mention and assignee pickers.
- Editing a comment can add or remove mentions (`editComment(..., { mentions })`);
  only newly mentioned users are notified, once, and the same access check applies.
  Removing a mention stops that user's pending e-mail and channel deliveries.
- Followers choose a level: `all` (every comment and change), `mentions` (only
  comments that mention them) or `none`. `follow(..., false)` keeps the row at
  `none` as an explicit unfollow, and the user's own later comment respects it;
  `comment(..., { follow })` lets the author follow again (`true`) or stay out
  (`false`). Absent, a first comment follows at `all`.
- The state carries the latest 50 comments and `commentsCursor`;
  `comments(..., { before: cursor, limit })` (`GET …/:id/comments?before=`) reads
  older pages of up to 50 under the same access, oldest first, until `nextCursor` is
  null. The panel loads them with «تحميل الأقدم».
- Deleting a comment replaces its text in the notifications it produced with a
  neutral note and stops their pending e-mail and channel deliveries; editing one
  replaces the earlier excerpt with a neutral note. Messages already sent by e-mail
  or another channel cannot be recalled, and an open notification list shows the
  change after it reloads.
- Tags require update permission; lists filter with `?tag=<name>`. Tag suggestions
  name only tags of records the user may view, and simultaneous saves of one
  record's tags keep the last one.
- Tags may be typed with harakat; they are stored without Arabic marks or tatweel.
  Tags compare on a normalized key (letter case folded, أ إ آ ٱ written as ا), so
  «Case A» and «case a», or «إدارة» and «ادارة», are one tag shown in the spelling
  saved first; `?tag=` and tag suggestions use the same key. ى/ي and ة/ه stay apart.
- Every update stores before/after values in `field_changes` inside the save
  transaction. Readers only see changes of fields they may read.
- `followerListeners(registry, () => adula().collaboration)` notifies followers of
  updates and document transitions. Its access checks run on the event's
  transaction; a custom actor loader should accept the connection passed as the
  second argument of `load(id, db)`, as `ActorStore` does.

## Assignments and "my tasks"

`Assignments` assigns work on a record (update permission required; the assignee
must be able to read the record). `/my-tasks` lists the user's tasks; only the
assignee completes and only the assigner cancels. Approval steps of workflows
create assignments of kind `approval`. A due date must be a real calendar day
(otherwise 422 `E_ASSIGNMENT_DUE`); an open task past its due date reports
`sla: 'overdue'` after its last day in the system time zone. The open counts cover
only items on records the user can still read.

The assigner follows the tasks they assigned in «مهامي» → «أسندتها»
(`/my-tasks?tab=by_me`): `mine(actor, { role: 'assigner', status: 'all', kind: 'task' })`
lists manual tasks by `assigned_by`, open and closed, with the assignee, closing date and
closing note, under the same record re-check and cursor (#129). Workflow approvals stay
out of that tab because they record the submitter as the assigner.

## Notifications, templates, e-mail and realtime

- `notifyWithTemplate(db, userId, key, variables)` writes a notification from a
  message template. Defaults live in AdulaJS (`DEFAULT_TEMPLATES`); administrators
  edit wording at `/admin/templates` (placeholders are validated).
- Record templates (`comment.*`, `record.changed`, `assignment.*`, `workflow.decided`,
  `workflow.failed`, `workflow.sla_*`) name the record with `{{record}}`: its title in
  guillemets («ORD-0007») read under the recipient's own access, or `#id` when the record
  is gone or the recipient cannot read a title field. `{{id}}` stays available, and a
  caller that passes only `id` still gets `#id` in `{{record}}`. A workflow notify step's
  `variables` merge over these defaults: a step that sets its own `id` without `record`
  still gets `{{record}}` for the run's record. Comment, mention, record-changed and
  assignment notifications pass `record` for each recipient; editing or deleting a comment
  re-renders its notifications with the title as the recipient reads it then, and a
  deleted record's change notice reads `#id`. `recordName(resources, name, id, viewer, db)`
  and `recordNameFor(resources, actors, name, id, userId, db)` (`collaboration/shared.ts`)
  compute the value on the caller's transaction; `ResourceService.titles(name, ids, actor,
  db?)` takes the transaction too.
- Templates with mail enabled are e-mailed by the worker
  (`deliverNotificationMail`, three attempts), and sent to the SMS/WhatsApp provider
  for users who enabled it ([notification channels](integration.md#notification-channels)).
- A database trigger NOTIFYs on commit; each web process forwards the signal over
  SSE (`@adonisjs/transmit`, channel `notifications/<userId>`), and the bell
  refreshes without a page reload.
- Every notification leads to where the reader acts on it. The last argument of
  `notify`/`notifyWithTemplate` names a record (`{ resource, recordId }`), a page
  (`{ link: { kind, id? } }`), or both; the link is opened first and the record is the
  fallback. Kinds: `assignment` (the task in «مهامي», `/my-tasks?task=<id>`), `import`,
  `webhook`, `delegations`, `backups` and `setup`. AdulaJS resolves the address when the
  notification is read (`notificationLinkHref`), so stored rows survive route changes, and
  drops a link whose task no longer exists.
- Notifications that ask for an action (a new task or approval, an approval due soon or
  overdue) open the task; informational ones (a task done or cancelled, comments, record
  changes, an escalation to a manager) open the record. A task that is no longer open shows
  its state on the notification.
- Opening goes through `/notifications/:id/open`: it marks the notification read and
  redirects with `return=notifications`, so the record's close control and the page's
  «العودة إلى الإشعارات» link return to the list. The whole row is the link; e-mails and the
  bell's «عرض» use the same address.

## Outgoing webhooks

Administrators subscribe HTTPS endpoints to domain events at `/admin/webhooks`.
Deliveries are queued once per event, carry the event envelope only (never record
fields), and are signed:

```
X-Adula-Signature: sha256=HMAC_SHA256(secret, "<X-Adula-Timestamp>.<raw body>")
X-Adula-Delivery: <uuid>   # deduplicate on this
```

Failures retry for six attempts with growing delays; the creator is notified on
final failure and can retry from the delivery log. Private and loopback targets
are refused in production.

## Inbound webhooks

Administrators add inbound sources at `/admin/webhooks` (section «الروابط الواردة»).
Each source has a key, a generated secret (shown once, rotatable) and header names
that default to GitHub's. Senders post to `POST /webhooks/in/<key>`:

```
X-Hub-Signature-256: sha256=HMAC_SHA256(secret, <raw body>)
X-GitHub-Event: pull_request          # the event name
X-GitHub-Delivery: <id>               # deduplicated per source
```

A missing or wrong signature is refused before anything is stored. Each delivery
is stored once and raised through the outbox as `inbound.<key>.<event>` with the
payload `{ source, delivery, event, body }`. Applications react with an idempotent
listener in `start/listeners.ts`, for example:

```ts
{
  name: 'projects.link_pull_requests',
  event: 'inbound.github.pull_request',
  handle: async (event, trx) => {
    const body = event.payload.body as { pull_request?: { title?: string } }
    // Find TSK-000123 in the title and move the task, inside trx.
  },
}
```

The delivery log shows every stored delivery and can raise it again.

## API tokens and OpenAPI

Administrators create read or read-write tokens under «الإعدادات ← رموز API»; a token
whose owner is not an administrator is refused. `/api/v1`
accepts `Authorization: Bearer <token>` only (no cookies, no CSRF) and exposes the
same resource operations with the token owner's current permissions.
`GET /api/v1/openapi.json` describes the resources and actions the caller may use, and
`GET /api/v1/client.ts` returns a typed TypeScript client generated from it
([Integration](integration.md#resource-api-and-the-generated-client)).

## Lists: filters, export, bulk actions and deleted records

Generic index pages filter each filterable field by its type: «أيٌّ من» (several values)
for lookups, texts and relations, «من / إلى» for numbers, amounts and dates, and
«فارغ / غير فارغ» for every field. Saved views keep these filters. The URL form is
`filters[status][in]=open,closed`, `filters[total][gte]=1000`, `filters[notes][empty]=true`.

### Shared saved views and their audience

«حفظ العرض الحالي» opens a Dialog with the view's name, «مشترك» for users who may share,
and pickers for the roles and units the view is meant for (ADR 065).

* **Who may share.** Publishing a view takes the `share` action, «مشاركة العروض» in the
  roles matrix, offered on every resource with the `savedViews` feature and on «كل
  الكيانات». `manage` includes it. A `share` rule written in the matrix, by `setRule` or in module
  `defaultRoles` takes no field list (422 `E_RULE_FIELDS`) and no conditions
  (422 `E_RULE_CONDITIONS`); only the rules the upgrade mirrors may keep conditions. `describe()`
  returns `canShareViews`, so the list offers «مشترك» only to users who hold it. Saving
  `shared: true` without it is 403 `E_FORBIDDEN`.
* **Audience.** A shared view may name roles, units or both. A reader other than the author
  sees it when they hold one of the roles (deployment-wide or at a unit) AND are a member of
  one of the units or of a unit below it: AND across the two lists, OR within each list. A
  view with no audience reaches every reader, as before. A deleted role or unit narrows an
  audience and never widens it. The author always sees the view with its audience; a
  colleague never receives the audience.
* **Still limited.** A colleague's shared view is listed only while its author holds
  `share` on the resource, and only when it queries fields the reader may query.
* **Options.** The units offered are the author's units and those below them; the roles are
  those held deployment-wide or at a unit within the author's scope. Other ids, a malformed
  list or more than 50 ids per list are 422 `E_VIEW_AUDIENCE`.

Routes in a new system:

| Route | Meaning |
|---|---|
| `POST /resources/:resource/views` | Saves a view. `audience: { roles?, units? }` is optional: left out, a shared view keeps its stored audience; `null` (or empty lists) clears it. |
| `GET /resources/:resource/views/audience` | `{ data: { roles: [{ id, name }], units: [{ id, name, path }] } }`, where `path` is the unit names from the root joined by « / ». 403 without `share`. |

**Upgrade.** Migration `1770000000062_saved_view_audiences` adds the audience columns and
mirrors each `update` rule as a `share` rule with the same role, subject, inverted flag and
stored conditions, so who may share, and who sees existing shared views, is unchanged. It
skips the subjects that are not resources (`core.users`, `core.ai` and `core.org_units`),
denials with a field list (they never matched a check without a field) and a `share` rule
that already exists; a copied allow keeps no field list. `manage` rules already cover
`share` and are not copied. An administrator can remove the mirrored conditional rules in
the role matrix but cannot add new ones. Roles
created after the upgrade share only once an administrator grants `share`. Systems created
earlier copy `app/controllers/saved_views_controller.ts`, `app/validators/saved_view.ts` and
the audience route in `start/routes.ts` from a new system.

«تصدير النتائج» offers «ملف Excel (xlsx)» or «ملف CSV» of every record matching the
current search and filters, not just the loaded rows, with the columns the user may read.
The workbook is right-to-left with typed numbers, amounts and dates. Exports above 5000 rows are
refused with a request to narrow the filters.

Selecting rows shows a bulk bar with the actions the user may take: delete, submit,
cancel, restore in «المحذوفات», and actions the application defines in `start/bulk_actions.ts`:

```ts
defineBulkActions('tasks', [
  { key: 'markDone', label: { ar: 'تعليم كمنجزة' }, values: { done: true } },
])
```

Each selected record is checked separately against the user's permissions; the result
lists the records that could not be changed and why. Users who may delete a resource see
«المحذوفات» and can restore deleted records (ADR 046).

## Dashboards

`start/dashboards.ts` declares indicator pages served at `/dashboards/:name`:

```ts
defineDashboard({
  name: 'orders_overview',
  label: { ar: 'لوحة الطلبات' },
  widgets: [
    { key: 'orders', label: { ar: 'عدد الطلبات' }, resource: 'orders', measure: 'count' },
    { key: 'total', label: { ar: 'الإجمالي' }, resource: 'orders', measure: { sum: 'total' } },
    { key: 'byStatus', label: { ar: 'حسب الحالة' }, resource: 'orders', measure: 'count', groupBy: 'status' },
  ],
})
```

Every number is computed as the viewer through `aggregate()`, within the viewer's scope;
a widget over data the viewer cannot read is not shown.

## CSV import

Generic index pages offer «استيراد من ملف» (Excel or CSV) to users who may create records. Columns
are matched to writable fields, the worker saves each row through
`ResourceService` with the importer's permissions, and `/imports` shows progress
and row errors. Templates, dry-run checks, upsert by a unique field, the import API and
format adapters are described in [Integration](integration.md#imports).

## Printing

`GET /resources/<name>/<id>/print` renders an RTL A4 page with the fields the user
may see. Set `GOTENBERG_URL` (see `docker-compose.pdf.yml`) to add `?format=pdf`.

### Print templates

`?template=<key>` prints with a template instead of the generic layout (ADR 048). The
record page's «طباعة» opens a dialog listing the generic print, the resource's code
templates and the active administrator templates, with HTML or PDF (when configured).

* **In code.** `printTemplates` on a resource declares a layout: `key`, `label`, `paper`
  (A4, A5, Letter), `orientation`, plain-text `header`/`footer`, the `fields` to print,
  `lines` (hasMany fields and their columns) and `totals` (a money/number field, or the
  sum of a line column). Unknown fields are definition errors.
* **In the administration.** «قوالب الطباعة» (`/admin/print-templates`) creates and edits
  templates per resource in a safe `{{ }}` language: `{{field.key}}`, `{{label "key"}}`,
  `{{#each lines.items}}…{{row.column}}…{{/each}}`, `{{#if field.x}}…{{else}}…{{/if}}` and
  the helpers `date`, `money`, `number`, `digits`, `label`, `total`, plus `{{logo}}`,
  `{{company}}`, `{{id}}`. Markup is limited to structural tags; scripts, links, images
  and remote CSS are removed. Each save adds a version; a preview renders the draft on a
  record the administrator may read.
* Values are printed only when the reader may read them, exactly as on the record page.
  Dates follow the calendar preference and digits the new «الأرقام في المستندات المطبوعة»
  preference (Latin or Arabic-Indic). Every print records a `printed` activity with the
  template key, version and format.

## Two-factor authentication

TOTP two-factor authentication with recovery codes is available (ADR 042); see
[Authentication](authentication.md).

## Documents and workflows

Submittable resources support submit, cancel and amend-by-copy (a cancelled
document is copied with its inline lines into a new draft).

Workflows are code in the application's `app/modules/<module>/workflows/` and are
listed in its module's `workflows` array:

```ts
export default defineWorkflow({
  name: 'order_approval',
  version: 1,
  resource: 'orders',
  label: 'اعتماد الطلبات',
  start: 'size',
  steps: {
    size: { type: 'condition', when: (o) => BigInt(o.total ?? '0') >= 1000000n, then: 'manager', else: 'done' },
    manager: { type: 'approval', label: 'موافقة المدير', assignees: { role: 'department_manager' }, approve: 'mark', reject: 'rejected' },
    mark: { type: 'update', values: { status: 'approved' }, next: 'tell' },
    tell: { type: 'notify', to: 'submitter', next: 'done' },
    done: { type: 'end', outcome: 'approved' },
    rejected: { type: 'end', outcome: 'rejected', cancelDocument: true },
  },
})
```

Step types: `condition`, `update`, `notify`, `approval`, `decision`, `delay`, `http`, `end`.
`{ role }` recipients name the role's stable key (`roles.key`, set when the role is
created or once in the roles screen). Administrators can rename the Arabic display
name without detaching approvers. A role without a key is still matched by its
name, and `adula:doctor` (`workflows.roles`) warns about such references.
Submitting a document starts the newest version; the run keeps that version.
Change a workflow by adding a new version; move unfinished runs explicitly with
`WorkflowEngine.migrateRuns`. The worker advances due runs; approvers decide in
`/approvals`; failed runs are retried from `/admin/workflows`. HTTP steps send a
stable `Idempotency-Key` because a crash may repeat the call. Transitions are resolved
from the step table itself (ADR 044); `WorkflowDefinition.machine` is deprecated.

### Delegation while out of office

A user delegates their workflow approvals to a colleague for a date range in
`/account/delegations` («التفويض أثناء الغياب»); administrators manage anyone's in
`/admin/delegations`. While the delegation is in force:

* new approvals for the user open for the delegate («نيابة عن ...»), provided the
  delegate can view the record; the user still sees and can decide them;
* the user's pending approvals appear in the delegate's My tasks and can be decided
  there;
* the run's history names who decided and on whose behalf.

A user picks a delegate on their own organization path (the same unit, an ancestor or a
descendant); administrators may choose anyone. A user without an organization unit
cannot delegate by themselves.

Delegation never widens record access (the delegate's own rights still apply), never
covers manual tasks, and never lets anyone approve a request they submitted. It ends at
its last date or when revoked; revoking returns the routed approvals to the approver.
Routing is one hop: if the delegate is away too, the approval stays with its approver.
Ranges are inclusive calendar days of the system time zone (`timeZone` in
`config/adula.ts`, an IANA name such as `Asia/Riyadh`; UTC when unset). With
`Asia/Riyadh`, a delegation dated 1 to 3 November runs from local midnight on
1 November to the end of 3 November. One delegation per user at a time. Code:
`WorkflowDelegations`.

Due dates (`dueInDays`, and the date of an SLA deadline) are calendar days of the same
zone. Pass the zone to `WorkflowEngine`, `Assignments` and `WorkflowDelegations`
(`timeZone` option); the reference `app/services/adula.ts` does.

### SLA deadlines and escalation

Approval and decision steps may declare a deadline in hours and what happens when it
passes:

```ts
manager: {
  type: 'approval',
  label: 'موافقة مدير القسم',
  assignees: { role: 'department_manager' },
  sla: {
    hours: 48,
    dueSoonHours: 8, // reminder; default a quarter of hours, 0 for none
    // 'overdue' (default) tells the approvers; 'notify' also tells the target;
    // 'reassign' moves the approval to the target.
    escalate: { action: 'notify', to: { manager: 'general_manager' } },
  },
  approve: 'director',
  reject: 'rejected',
},
```

`to` is any recipient (`{ role }`, `{ users }`, `'submitter'`, a function) or
`{ manager: roleKey }`: holders of that role scoped to the approver's organizational
unit, or to the nearest ancestor unit (the same rule as `RoleHolders.at`, below). Schedule the `sla:` job family
(`node ace sla:evaluate`, every minute; the reference `start/scheduler.ts` does).
Each pass sends one reminder per approval and escalates each overdue step once
(`workflow_escalations`), through the message templates `workflow.sla_due_soon`,
`workflow.sla_overdue` and `workflow.sla_escalated`. My tasks and the record's
workflow panel show the state: «في الموعد»، «يقترب الموعد»، «متأخر». SLA hours are
wall-clock hours (no business calendar).

## Role holders in the organization tree

A role may be assigned at an organizational unit (`user_roles.org_unit_id`): it then applies
to that unit and the units below it. `RoleHolders` answers the two questions applications
otherwise compute by hand from global roles:

```ts
import { RoleHolders } from 'adula'

const holders = new RoleHolders(db)
// Active users holding the role at unit 1.2.4, or at the nearest ancestor unit that has any.
await holders.at('1.2.4', 'clinic_head') // [17]
// The roles user 17 holds effective at unit 1.2.4: nearest unit first, then deployment-wide.
await holders.of(17, '1.2.4')
// [{ roleId: 3, key: 'clinic_head', name: 'رئيس العيادة', unitPath: '1.2' },
//  { roleId: 5, key: 'reviewer', name: 'مراجع', unitPath: null }]
```

`at` uses the rule of the workflow `{ manager: roleKey }` target (ADR 044), and the engine calls
the same code: disabled users never hold a role, deployment-wide assignments (no unit) are not
holders «at» a unit, and an unknown role has no holders. A path is matched by its ancestors
whether or not a unit has that exact path: `at('1.2.999', key)` answers with the holders of 1.2. `of` returns nothing for a
disabled user. Note the asymmetry: a deployment-wide assignment is listed by `of` (with
`unitPath: null`) but never makes its holder a unit's holder in `at`. Neither checks the user's unit membership; record access additionally intersects
role scope with the user's units (ADR 002). Both accept `{ db }` to read inside a transaction,
and a malformed unit path throws.
