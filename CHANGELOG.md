# Changelog

## Unreleased

* A write's success message no longer disappears when the notification bell's live connection
  reaches the server between the write and its page (#337). The message was lost and the data
  saved, so a save could look as if it had failed. The starter's session middleware now keeps
  waiting messages through `/__transmit/events`, `subscribe` and `unsubscribe`, as it does for
  background JSON reads. Systems created earlier copy `app/middleware/session_middleware.ts`.

* The shell's browser tests no longer fail on a slow runner because their scroll was undone.
  The page's deferred task count lands just after the page; Inertia notes the scroll position
  as it lands and puts it back on the next frame, so a scroll made in between returned to 0.
  The tests now scroll while no Inertia request is in flight, as `collaboration.spec.ts`
  already did. No package changes.

## 2.8.0 — 2026-12-30

* **Before upgrading an existing system to this version, back up the database.** The version
  has four migrations (`1770000000060` to `1770000000063`); run `node ace migration:run` once
  for all of them. The first merges duplicate tags and cannot be undone except by restoring
  the backup; see the tags entry (#121) below.

* Fixes from the release review. «مهامي» keeps its five tabs on a phone screen: the row
  scrolls sideways and shows the current tab instead of running past the edge (#129). In the
  save-view dialog a long unit path wraps inside the dialog instead of pushing the picker and
  the badge's remove button out of it, and the role and unit search matches any alef, ta
  marbuta or ya form, as the form pickers do: «ادارة» finds «إدارة» (#147). Systems created
  earlier copy `inertia/pages/work/my_tasks.tsx` and update `data-table` through `adula:ui`.

* The assistant's proposal dialog and the import dialog's row report no longer scroll their
  shadcn `Table` in a native `overflow-auto` or `overflow-y-auto` element (#332). A long
  proposal or report scrolls down inside a shadcn Scroll Area with the theme's bar (ADR 055); a
  wide value still scrolls sideways in the Table's own area, and a short one shows no bar. The
  ADR 055 source check now refuses a Table wrapped in `overflow-auto` or `overflow-y-auto` as
  well as `overflow-x-auto`, and a browser spec proves the proposal dialog in the light and dark
  themes. Systems created earlier update `shell` and `resource-import` through `adula:ui`.
* Comment notifications are grouped per record (#298, ADR 066). While a follower's
  `comment.created` notification for a record is unread, a new comment updates it instead of
  inserting another: «3 تعليقات جديدة على …» with the latest comment as its body. After it is
  read, the next comment starts a new one. The grouped notification has one delivery per
  channel (e-mail, SMS/WhatsApp) while unread; a pending delivery sends the latest text and one
  already sent is not repeated. Deleting a comment rewrites the grouped notification's text and
  never withdraws its deliveries: it quotes the latest live comment that reached the follower,
  while they can still read the record, or else the neutral note, so deleting the only comment
  before it was sent sends «حُذف هذا التعليق.» once per channel. A comment written after they
  lost access or stopped following is never quoted. The channel worker reads the text again
  right before it sends. A deletion or an edit locks the grouped notifications in the order a
  comment does, so a concurrent comment is quoted and neither deadlocks. The
  notification shows the time of its latest comment. Two concurrent comments update one
  notification. The default template's subject now uses
  `{{comments}}`; edited templates keep their wording and may add `{{comments}}` or
  `{{count}}`. Additive migration `1770000000063_notification_digests` adds
  `notifications.digest_key`, `digest_count` and `digest_at` with a partial unique index, and
  the table `notification_digest_comments` (run `node ace migration:run`); existing
  notifications are not grouped.
* The role permissions matrix, the delegations table and the sync run history no longer wrap
  their shadcn `Table` in a plain `overflow-x-auto` element (#313). Since #177 the Table
  scrolls sideways inside its own Scroll Area (ADR 055), so the wrappers were leftover native
  scrollers that new systems copied. The delegations table keeps its rounded card frame, now
  clipping with `overflow-hidden`. The ADR 055 source check refuses a Table wrapped in
  `overflow-x-auto` again, and a browser spec proves the three wide tables still scroll with
  the themed bar in the light and dark themes. Systems created earlier may copy
  `inertia/pages/admin/roles/show.tsx`, `inertia/components/delegations.tsx` and
  `inertia/components/sync-jobs.tsx`.
* Fixed: a record page opened by its own address no longer shrinks when its deferred
  sections (line items, related records, activity) replace their placeholders (#307). The
  registry's `resource-show` placeholder had a fixed height of three or four rows, taller
  than a short loaded section (163px against 119px for line items). It now has the loaded
  heading's height and one row no taller than the section's shortest loaded state: its
  empty message, or one activity entry. The page may grow when a long section arrives, but
  never shrinks under the reader. A browser test opens a record with two line items, with
  the CPU slowed three times, and checks that the content never shrinks from the first
  placeholder frame on, in both themes. The sections still load deferred (#31). Projects
  take the change with `adula:ui`.
* Fixed: Back pressed right after a visit could bring the page back at the top instead of
  where it was left (#312). Inertia saves scroll positions 100 ms after a scroll, into the
  history entry that is current when the save runs, so the visited page's reset to the top
  could be written over the entry Back restores. The shell's `workspace.tsx` now keeps the
  positions the entry held when Back arrived and applies them again after Inertia's
  restore. A browser test presses Back as soon as the address changes, with the CPU
  throttled 4×, six times in each theme; the #177 test no longer waits for the save before
  Back. Projects take the change with `adula:ui`.

* The integrated acceptance scenario's browser step runs in CI again (#286):
  `pnpm test:integrated --browser` now reads the application's tabs as tabs
  (`صفحات التطبيق: الموظفين`, role `tab`), not links. The person profile «الموظفون» was
  always a tab of «الموظفين»; the check looked for links, and only the breadcrumb's current
  page («التشغيل», role `link`) matched one. The facility manager's leaves list is read by
  the employee record's title, its employee number, as `titleFields` derives it. The
  scenario's «التشغيل» page no longer sorts or filters its lists by field, which ADR 032
  refuses to an actor with conditional rules such as the facility manager (403); it orders
  and narrows the rows itself. The functional acceptance spec proves the manager's
  «التشغيل» payload, and a failed browser step leaves each page's screenshot and markup,
  which CI keeps with the logs.

* A record dialog's related sections (ADR 060) show lookup values by their labels, as the
  list does, instead of their stored keys (#286): «سنوية», not `annual`. Each
  `RelatedSection` now carries `lookups`, the options of the dependent resource's lookup
  fields, and the registry's `resource-show` passes them to `ResourceValue`. Projects take
  the display change with `adula:ui`.

* Fixed: the repository script `node scripts/ui-registry.mjs register` no longer exists
  (#163). Its hard-coded component table was older than `packages/ui/registry.json` and
  replaced whole items, dropping declared dependencies and files such as `resource-value`'s
  `field_values.ts`. `registry.json` is edited directly; only `shell` still rewrites its
  one item. The `@adula/ui` README says so, and a registry test asserts the command is
  refused without touching `registry.json`.

* The dependency audit no longer ignores GHSA-vfj7-8cjw-p6xm (braces, #80) or
  GHSA-fc5q-39xc-vjpf (picomatch, #170): GitHub withdrew both advisories (2026-10-23 and
  2026-11-18), so `pnpm audit --prod --audit-level high` passes with no exception in
  `pnpm-workspace.yaml`, and any new high advisory on those packages fails CI again.

* A scoped record can take its organization unit from the narrowest of several optional
  parents (#132): `scope: { from: 'siteId', or: ['areaId'], fallback: 'root' }` places a
  create without `orgUnitId` in the site's unit, else the area's, else the single root unit
  (`422 E_SCOPE_ROOT` with several roots). The form shows no unit picker, and
  `ResourceService.rehome` on a site or an area moves only the records that parent decides.
  Existing `scope: { from }` declarations behave as before.

* The reference application's supplier visits fixture consumes optional scope parents
  (#132): a visit created without `orgUnitId` lands in its supplier's unit, else its supply
  category's, else the single root, its form has no unit picker, and a listener on each
  parent's `updated` event rehomes the visits when a supplier or category moves unit.
  Functional and browser acceptance tests cover each case over HTTP and in the form.

* A shared saved view can name an audience of roles and units (#147, ADR 065): it then
  reaches only its author and readers who hold one of the roles and belong to one of the
  units or a unit below them. `SavedViews.audienceOptions` offers the roles and units within
  the author's organization scope, and `save` refuses others with 422 `E_VIEW_AUDIENCE`.
  Publishing a view now takes a `share` action of its own, which the role matrix offers on
  resources with saved views; `describe()` returns `canShareViews`. Migration
  `1770000000062_saved_view_audiences` adds the audience columns and mirrors each `update`
  allow and denial as a `share` rule, so nobody gains or loses the right on upgrade; run
  `node ace migration:run`. A role created after the upgrade shares only once an
  administrator grants it `share`. A deleted role or unit narrows an audience and never
  widens it.

* «حفظ العرض الحالي» in the list opens a Dialog (#147, ADR 065) with the view's name and,
  only when `describe()` returns `canShareViews`, «مشترك» with searchable role and unit
  pickers loaded from `GET /resources/:resource/views/audience`. Leaving both empty shares
  the view with every reader of the resource. Systems created earlier update `data-table`
  through `node ace adula:ui` (it now also needs `dialog`, `long-dialog` and `label`), and
  copy `app/controllers/saved_views_controller.ts`, `app/validators/saved_view.ts` and the
  audience route in `start/routes.ts` from a new system; without them the dialog cannot load
  the roles and units.

* The role page warns about a role that may create or edit a scope-inheriting resource
  without «عرض» on its parent (#149): one entry per gap names the resource and the parent,
  it appears as soon as a saved or removed rule leaves such a gap, and it goes once the
  parent is granted. `GET /admin/roles/:id` returns `warnings`, and so does
  each rule write as JSON. Systems created earlier copy
  `app/controllers/admin/roles_controller.ts` and `inertia/pages/admin/roles/show.tsx`.

* The reference application takes a saved view's audience over HTTP (#147, ADR 065):
  `POST /resources/:resource/views` accepts an optional `audience` of role and unit ids
  (left out, it keeps a shared view's stored audience; null clears it), and
  `GET /resources/:resource/views/audience` returns the roles and units the actor may name,
  each unit with the names of its path, or 403 without the `share` action. A malformed or
  out-of-scope audience answers 422 `E_VIEW_AUDIENCE`.

* `RolesAdmin.get` returns `warnings` (#149): every scope-inheriting resource the role may
  create or update without any view rule on a parent named by `scope.from` or `scope.or`,
  with the child, the parent field, the parent resource and their Arabic labels. The doctor,
  the installer and the roles screen now share one check, and the doctor's output is
  unchanged.

* The users screen («الأشخاص») warns when single sign-on can create accounts while a person
  without an e-mail exists (#218, ADR 058 §6): signup is open, at least one provider is
  configured and not switched off, and such a person is stored. That person's first sign-in
  through the provider would create a second user; the warning says to store their e-mail,
  then invite them. The page receives the condition as the `ssoPersonWarning` prop. Systems
  created earlier copy `app/controllers/admin/users_controller.ts` and
  `inertia/pages/admin/users/index.tsx`.

* Tests and records for the shared organization structure and persons without sign-in
  (#218): a workflow step whose only role holder cannot sign in behaves as with no holder,
  a person activated by invitation signs in with the password set on acceptance, an
  `orgUnit` field imports by code under `orgUnitCode.unique: 'type'` only with one type, and
  the upgrade test keeps a free-text tree's types with no code and doctor `org.types`
  passing. ADR 057 and ADR 058 gain implementation notes on where the code differs from
  their text. No behaviour changes.

* Documentation for the authorization work (#132, #147, #149, #218): inherited units from
  optional parents, `E_SCOPE_ROOT` and rehome listeners in `docs/resources.md` and its
  Arabic version, shared view audiences and the `share` action in `docs/business-features.md`,
  and the users-screen SSO warning in `docs/authentication.md` and its Arabic version.
  ADR 065 notes how the audience options label units, and GAPS.md drops the #147 entry.

* The main resource list no longer shows the browser's native horizontal scrollbar when its
  columns do not fit (#177): `data-table` now scrolls sideways inside `Table`'s Scroll Area,
  with the theme's thin bar and the actions column still pinned with its shadow; while the
  columns fit, the viewport stays visible, so the header sticks to the page as before.
  Systems created earlier update `data-table` through `adula:ui`.

* Integer fields can declare `display: 'plain'` to show an identifier such as a
  registration number as written, 12345 rather than 12,345, in lists, record details,
  filter chips and printed templates (#112). Integer fields without it keep their digit
  grouping, and `defineResource` refuses `display` on any other type or with another value.
  Systems created earlier update `field_values` and `resource-value` through `adula:ui`.

* The browser test that Back restores the page's scroll position (#177) presses Back only after
  the visit has finished and Inertia's debounced scroll save has run, so a fast Back no longer
  lets the previous page's save overwrite the restored entry on a slow runner.

* The workspace page and wide tables no longer show the browser's native scrollbars (#177).
  From the large breakpoint the page area is a shadcn Scroll Area whose viewport is Inertia's
  `scroll-region` (and `[data-page-scroll]`), so its thin bar uses the theme's colours, stays
  at the inline end and Inertia still restores the position on Back. shadcn `Table` wraps its
  container in a horizontal Scroll Area by default; `scrollArea={false}` keeps the plain
  `overflow-x-auto` container. ADR 055's exceptions are updated.
  Systems created earlier update `table` and `data-table` through `adula:ui` (`table` now
  depends on `scroll-area` and `messages`) and copy `inertia/layouts/workspace.tsx` from a
  new system.

* The browser test that a record page visited directly stays still once loaded now runs with
  the CPU slowed three times and starts measuring once the deferred sections (line items,
  related records and activity) are on screen rather than when their response arrives, so a
  slow runner no longer catches their loading placeholders (#301).

* The browser tests that post a comment (older comments, follow levels, record collaboration
  and record dialogs) read its text from the thread only, so a composer that still holds the
  posted text right after submitting no longer matches twice (#123).

* Dependency security fix: the Inertia client (`@inertiajs/core`, `@inertiajs/react` and
  `laravel-precognition`) now resolves `axios` ^1.21.0 (GHSA-6746-99mh-37fc, high) and
  `es-toolkit` ^1.53.1 (GHSA-mc5p-3gj7-h877, high) by override, so
  `pnpm audit --prod --audit-level high` passes again.

* Mention and assignee candidates can be told apart and searched beyond ten (#124).
  `MentionCandidate` adds `detail`: up to two role names and two unit names of the
  candidate, «مدير · المالية», or null. Only units within the actor's organization scope
  (its units, their ancestors and descendants) are named, and only roles that are
  deployment-wide or held at such a unit, so the detail reveals nothing else about the
  organization. `RecordCollaboration.mentionCandidates(name, id, actor, search, { limit })`
  returns ten readers by default and up to `limit` (clamped to 1–25; a malformed value
  keeps ten), still only users who may read the record. `GET …/:id/mentions?limit=`
  passes it; the mention picker and the «إسناد مهمة» assignee list ask for 25, show the
  detail under each name and say when the first 25 are shown. Systems created earlier copy
  `app/controllers/record_collaboration_controller.ts` and update `record-collaboration`
  and `record-assignments` through `adula:ui` (#124).

* A record's comments older than the latest 50 can be read page by page (#123).
  `RecordCollaboration.comments(name, id, actor, { before, limit })` returns
  `{ data, nextCursor }` (`CommentPage`): up to `limit` comments (1 to 50, default 50) older
  than the cursor `before`, oldest first and presented as in the state, with the same record
  access and `comments` feature checks; `nextCursor` is null on the oldest page and a
  malformed cursor is refused with 422 `E_CURSOR`. The state adds `commentsCursor`, the
  cursor of the comments older than its latest 50 (null without any). `GET
  /resources/:resource/:id/comments?before=&limit=` serves it, and the panel's comment
  thread shows «تحميل الأقدم» at its older end until every comment is shown. Systems created
  earlier copy `app/controllers/record_collaboration_controller.ts` and `start/routes.ts` and
  update `record-collaboration` through `adula:ui` (#123).

* Dependency security fix: `adula` pins `papaparse` 5.7.1
  (GHSA-2m3w-6mh6-8j3w, high), used by CSV import, so `pnpm audit --prod --audit-level high`
  passes again.

* A user who unfollowed a record stays unfollowed after commenting on it, and followers
  choose a level (#126). Migration `1770000000061_follower_levels` adds `followers.level`
  (`all`, `mentions` or `none`; existing followers keep `all`); run `node ace migration:run`.
  `RecordCollaboration.follow` takes `true` (`all`), `'mentions'` or `false`, which now keeps
  the row at level `none` as an explicit unfollow instead of deleting it, so a project that
  reads `followers` directly should filter out `level = 'none'`. `comment()` takes an
  optional `follow`: absent follows the record at `all` unless the author already follows it
  or unfollowed it, `true` follows again after an unfollow (keeping `mentions`), and `false`
  leaves the author's following unchanged; any other value is refused with 422 `E_FOLLOW`.
  `comment.created` and `record.changed` reach followers at `all` only, while `mentions`
  followers still receive `comment.mentioned`. The state's `following` and `followers` count
  levels `all` and `mentions`, and `followLevel` gives the viewer's level (null when they
  never followed). `POST …/comments` accepts `follow` and `PUT …/follow` accepts `level`;
  the panel offers «كل النشاط» / «الإشارات فقط» beside «إلغاء المتابعة» and a «تابع السجل»
  box in the comment form, unchecked after an unfollow and shown only while the user does
  not follow the record (a follower's comment keeps their level). Comment
  notifications are also grouped per record (#298). Systems created earlier copy
  `app/controllers/record_collaboration_controller.ts` and update `record-collaboration`
  through `adula:ui` (#126).

* Editing a comment can change its mentions (#125). `RecordCollaboration.editComment` takes
  an optional `{ mentions }`: omitted keeps the comment's mentions, a list replaces them
  (`null` clears them like `[]`) with
  the same checks as `comment()` (a user who cannot read the record is refused with 422
  `E_MENTION`). Only newly mentioned users receive `comment.mentioned`, with the edited text
  and the record's title, and a later edit or deletion withdraws it like the others;
  re-editing without changing the mentions notifies nobody again. Removing a mention stops
  that user's pending `comment.mentioned` e-mail and channel deliveries. `PATCH
  /resources/:resource/:id/comments/:comment` accepts `mentions`, and the comment edit form
  shows the current mentions with «إشارة إلى زميل» to add or remove one. Systems created
  earlier copy `app/controllers/record_collaboration_controller.ts` and update
  `record-collaboration` through `adula:ui`.

* Notifications and the restore confirmation name a record by its title instead of its id
  (#120). Every record template (`comment.*`, `record.changed`, `assignment.*`,
  `workflow.decided`, `workflow.failed`, `workflow.sla_*`) offers `{{record}}`: the title in
  guillemets read under the recipient's access, or `#id`; the defaults read
  «<الكيان> «<code>»». A caller that passes only `id` still renders `#id`, and a project's
  edited template keeps `{{id}}`. Comment, mention, record-changed and assignment
  (created, approval, done, cancelled) notifications pass `record` for each recipient on
  their own transaction; an edited or deleted comment's notifications keep the title, a
  recipient who cannot read a title field reads `#id`, and so does a deleted record's change
  notice. Workflow notify steps, SLA reminders and failure notices pass `record` for each
  recipient on the run's transaction, and a notify step's `variables` now merge over the
  defaults: a step that sets its own `id` without `record` still gets `{{record}}` for the
  run's record. `ResourceService.titles` takes an optional `db` (the caller's
  transaction), so it never waits for a second pool connection. In lists, «استعادة», «عرض»,
  «تعديل» and row selection name the row by its `_title` (falling back to «السجل <id>»), and
  the trash dialog reads «سيعود «<code>» إلى السجلات النشطة». Systems created earlier update
  `inertia/components/ui/data-table.tsx` through `node ace adula:ui add data-table`.

* Record tags accept harakat and compare on a normalized key. A tag typed as «مُرَاجَعَة»
  is saved as «مراجعة» instead of being refused; «Case A» and «case a», or «إدارة» and
  «ادارة», are one tag shown in the spelling saved first, and `?tag=` and tag suggestions
  match either spelling. Migration `1770000000060_tag_keys` adds `tags.key` and merges
  existing tags that differ only by harakat, tatweel, letter case or alef form into the
  oldest one, keeping every record they were on; run `node ace migration:run` (#121).
  **The merge cannot be undone:** the other spellings are deleted, and the migration refuses
  a rollback, so back up the database first and return to an earlier version only by restoring
  that backup. Code of your own that inserts into `tags` directly must now set `key`, which is
  required and unique in place of `name`; `RecordCollaboration.setTags` does it for you.

* «مهامي» has a «أسندتها» tab (`/my-tasks?tab=by_me`) listing the manual tasks the user
  assigned to others, open and closed, with the assignee, the status, the closing date and
  the closing note; open ones can be cancelled there (#129). `Assignments.mine()` takes
  `role: 'assigner'` (default `'assignee'`, unchanged) to list items by `assigned_by` with
  the same status, kind and cursor options and the same per-record re-authorization; the
  counts stay the user's own open items, so the page subtitle on that tab describes the list
  instead of reading «لا مهام مفتوحة» above open tasks. Systems created earlier copy
  `app/controllers/assignments_controller.ts` and `inertia/pages/work/my_tasks.tsx`.

* «رجوع» pressed while a record's late deferred answer was still loading its page component
  no longer returns to the record just left (#280). `inertia/components/superseded_visits.ts`
  adds `dropSupersededPages(resolve)`: a page whose component finished loading after a
  history move ends as a cancelled visit, so the restored page and the history stay.
  Systems created earlier run `node ace adula:ui add shell` and wrap `resolve`
  in `inertia/app.tsx`: `resolve: dropSupersededPages((name) => …)`.

* The list under a record dialog no longer renders again when the dialog opens, switches
  between the details and the form, saves or closes (#104). `DataTable` reads the page once
  and passes a memoised body its list address (the dialog's `overlay.list` while one is
  open), the created record and the interface text; each row is memoised and its cells and
  actions no longer read the page. Changing the search, a filter or the sort still renders
  the rows. `ResourceActions` takes an optional `t`. Systems created earlier copy
  `inertia/components/ui/data-table.tsx` and `inertia/components/ui/resource-actions.tsx`.

* A record dialog, and the record page, renders complete on its first frame and no longer
  grows and jumps after it appears (#103). The record's view (`/resources/:name/:id/view` and
  the show page's `view` prop) now carries `collaboration`, `assignments` and `workflows`,
  each read with the record only when the resource offers it, under the same authorization
  as its own route, and omitted if it fails. `RecordCollaboration`, `RecordAssignments` and
  `RecordWorkflows` take an optional `initial` prop and send no request on mount when it is
  given, and an optional `onChange` with their fresh data after a comment, task or decision;
  `ResourceShow` passes them through and writes that data back into the record's view in
  history, so Back and Forward still show it. Systems created earlier copy
  `app/controllers/record_views_controller.ts` and `app/controllers/resources_controller.ts`
  (the new `recordSummaries`), and update the UI components through `adula:ui`.

## 2.7.0 — 2026-12-18

* A new system's lint keeps passing after a migration adds a table. Lucid regenerates
  `database/schema.ts` on every `migration:run`; the starter's `.prettierignore` now lists it,
  so the generated file is not checked for formatting. Systems created earlier add the line
  `database/schema.ts` to their `.prettierignore`.

* Role rules can name the unit a role is assigned at (ADR 064). `'$role.unit'` (`ROLE_UNIT`)
  on an `orgUnit` field, of the resource or across one belongsTo level, means the
  assignment's unit and its descendants: with `{ 'parent.unit': '$role.unit' }` one role,
  assigned at several units, acts in each on the records whose linked parent lies in that
  unit, without a role per unit and without copying the unit onto the record.
  - `ActorStore` resolves it per assignment to `{ $in: [unit ids] }`; such a rule applies to
    resources that are not scoped too. A deployment-wide assignment grants nothing through it.
  - `RolesAdmin.setRule` and module registration refuse it on another field type, with another
    operator or in a deny rule (422 `E_RULE_CONDITIONS`); the rule dialog offers
    «وحدة الدور» beside «المستخدم الحالي» on orgUnit fields.
    Systems created earlier copy `inertia/pages/admin/roles/show.tsx`.
* Security: the reference application uses Vite 8.2.6
  (GHSA-p4f5-76q4-ffq7, critical: a network-exposed development server could be abused).

* Design review fixes before release. A related record row opens its record in the same
  dialog over the list (`openRecord` keeps the open dialog's list). The record collaboration
  panel shows a heading instead of a single tab. The person screen offers «إنهاء الجلسات»
  and «انتحال الحساب» only to a person who signs in, and moves «تفعيل الدخول» beside the state
  badge. The users screen is now «الأشخاص». The profile dialog has a description. The org
  unit screens say «الوحدة الأم» and count members with Arabic number agreement. «نقل» stays
  disabled until another parent is chosen. Systems created earlier copy
  `inertia/pages/admin/users/{index,show}.tsx`, `inertia/pages/admin/org_units/{index,show}.tsx`,
  `inertia/components/profile-tabs.tsx` and `inertia/components/member_count.ts`.

* Resources choose their record features (#272, ADR 063). `defineResource({ features })`
  lists the features a resource offers: `comments`, `follow`, `tags`, `assignments`,
  `history`, `activity`, `print`, `savedViews`, `import` and `export`.
  - Without `features`, a resource keeps all ten, so existing systems are unchanged.
  - `describe()` sends `features`, and `exportable` follows `export`. The generated record
    dialog and list show only the enabled features.
  - The kit services refuse the others with 404 `E_FEATURE_DISABLED`:
    `RecordCollaboration`, `Assignments.assign`/`forRecord`, `PrintTemplates`, `SavedViews`,
    `ImportBatches`, export, the `tag` filter and `ResourceService.activity`. The OpenAPI
    document omits the import paths of a resource without `import`.
  - The activity log and field history still record every write.
  - The `domain.model` doctor check requires the Record features column of a resource that
    declares `features` to name exactly those.
  - `RECORD_FEATURES`, `featuresOf` and `hasFeature` are public.

* The structure screen no longer offers a move the server refuses under the owner's decision
  1b (#249): `OrgUnitsAdmin.structure` marks each unit `inScope` (inside the reader's
  memberships), and a unit outside the scope lists no target inside it. Systems created
  earlier copy `inertia/pages/admin/org_units/index.tsx`.
* Agents keep units and persons in core (#254, ADR 057 §8, ADR 058 §7). The managed AGENTS
  block gains rule 22: no application stores a unit's type, name, parent or code, nor a
  person's name, e-mail or sign-in, nor builds a parallel units or people table; it uses
  `orgUnit`, `orgUnitId`, `orgUnitProfile`, `user` and `personProfile`, never adds a column to
  `org_units`, and changes the structure through `OrgUnitsAdmin` with roles named in the domain
  model. The `schema-review` and `module-review` skills make a violation a blocking finding.
  `docs/resources.md` and its Arabic version list `orgUnitProfile` and `personProfile`, and
  GAPS.md records closing a unit that has history. Existing systems receive the rule and the
  skills with `node ace adula:upgrade`.
* The structural rule is hardened by the owner's decisions on its security review (ADR 057
  §5 addendum). A move that would widen what the mover sees (a unit outside the mover's
  memberships landing inside them) is refused with `403 E_ORG_STRUCTURE`, and the structure
  screen requires the second factor of anyone holding a structural action deployment-wide when
  the system requires it of administrators (`StructureRights.deploymentWide()`). Systems
  created earlier copy `app/middleware/structure_middleware.ts`.
* Applications attach their own data to a person (#253, ADR 058 §7). A resource declared
  `personProfile: true` gets a required `person` user field (first in list, form and show),
  one live record per person (a partial unique index created by the create-migration or added
  by `adula:resource:migration`), and the person fixed after create
  (`422 E_PROFILE_PERSON_FIXED`, the form shows it read-only). The registry refuses the identity
  keys `name`, `fullName`, `email`, `password`, `phone` and `disabledAt`
  (`E_PROFILE_IDENTITY_FIELD`) and a resource that is both a unit and a person profile.
  `ResourceService.personProfiles` lists a person's profiles the reader may view, and
  `navigation.hidden` no longer reports a `nav: false` person profile. The reference person
  page (`/admin/users/:id`) shows one tab per readable profile, created and edited in a dialog,
  through a `ProfileTabs` component the unit page now shares; systems created earlier copy
  `inertia/components/profile-tabs.tsx`, `app/services/profiles.ts`, the person page and its
  controller.
* Who changes the organization structure (#249, ADR 057 §5). A unit is created, renamed,
  coded, retyped, moved or deleted only by someone holding that action on the new
  `core.org_units` roles-matrix subject («الهيكل التنظيمي»: `create`, `rename`, `code`,
  `retype`, `move`, `delete`, `manage`) through a role assigned at the unit above its parent
  or higher, or deployment-wide; the parent itself, siblings and children never qualify, and
  the root level and units directly under a root belong to the system administrator. Every
  `OrgUnitsAdmin` write (rename included) takes the tree lock and reads the actor's roles
  fresh, a move checks both positions, disabled persons and persons without sign-in never
  qualify, and a refusal is `403 E_ORG_STRUCTURE`. `OrgUnitsAdmin.structure` and `rights`
  (and the exported `StructureRights`) give the screen each unit's allowed actions.
  `adula:doctor` adds `org.structure_roles`. The reference moves `/admin/org-units` out of the
  administrator-only group behind a `structure` middleware, filters the screen to the
  reader's scope and reach, hides refused actions and links the screen from the sidebar for
  non-administrators (`canManageStructure`); systems created earlier copy those files. Out of
  the box only the administrator holds the permission, so behaviour is unchanged until a role
  is granted.
* CI also runs on `merge_group`, ready for a merge queue once the repository can enable one
  (merging still updates the branch and reruns the checks), and the browser and packages jobs cache
  Chromium per Playwright version (docs/releasing.md).
* Related columns (#262, ADR 062): `list` and `show` accept `'<belongsTo>.<field>'`, for
  example `list: ['employee', 'employee.jobTitle']`, so an application shows a linked record's
  field instead of copying it. The value shows only when the reader may view that record and
  field under the linked resource's own rules, conditions and scope (owner, 2026-12-13);
  otherwise «غير متاح», the same for a hidden and a missing record. Values load with the
  related rows, one query per relation, and are display-only (no sort, filter or search).
  `defineResource` keeps `list`/`show` as own fields and adds `listColumns`/`showColumns`;
  `describe()` marks the columns with `relatedColumn`.
* Administrators add a person without sign-in, activate it by invitation and stop it again
  (#247, ADR 058 §2, §4, §5). `UsersAdmin.createPerson(actorId, { fullName, email? })` adds a
  person with no password (`core.users: create`, deployment-wide; `409 E_PERSON_MIGRATION`
  before the users migration). The kit migration `0059` adds `user_invitations.user_id`:
  `UserInvitations.invite(actorId, { userId, email? }, send)` invites an existing person (it
  needs `manage` on `core.users`, not the invite grant alone), and
  accepting it updates that person (e-mail, password, `email_verified_at`, sign-in) instead of
  creating a user, refused once the person was disabled, activated or their e-mail taken.
  `UsersAdmin.stopSignIn` stops sign-in, ends pending invitations, sessions and API tokens, keeps
  units, roles and records, and refuses the actor's own row (`E_SELF_SIGN_IN`) and the last
  administrator. `UserSummary.signIn` reports `invited` for a pending invitation. The users
  screens gain «إضافة شخص», a state badge, and the «تفعيل الدخول» and «إيقاف الدخول» dialogs;
  the roles matrix offers `create` on «الأشخاص والدعوات». Systems created earlier copy the
  files listed in docs/authentication.md.
* A field can reference an organization unit (#252, ADR 057 §4). The `orgUnit` field type
  stores the unit itself in an indexed integer column, a foreign key to `org_units` with
  `ON DELETE RESTRICT`, optionally limited to declared unit types
  (`{ type: 'orgUnit', types: ['facility'] }`, checked at boot). Its picker lists the units in
  the actor's scope of those types, labelled with name, code and ancestors, and searches by
  name or code. Every write that sets or changes the value refuses a missing unit, another type
  or, for a user write, a unit outside the actor's scope with `422 E_ORG_UNIT_VALUE`;
  `systemSave` skips the scope check only. Lists, details, exports and print show the unit's
  name with its code, filters offer the same choices, and CSV import matches the unit by its
  code. Deleting a unit that a value points at is refused naming the resource
  (`409 E_ORG_HAS_REFERENCES`), and so is retyping it to a type such a field refuses.
* Organization unit profiles (#251, ADR 057 §2). A resource declared with
  `orgUnitProfile: { types? }` holds an application's facts about a unit: scoped, one live
  record per unit (a partial unique index on `org_unit_id`, created by the create-migration
  or added by `adula:resource:migration`), the unit fixed after create
  (`422 E_PROFILE_UNIT_FIXED`) and limited to the declared `types` (`422 E_PROFILE_TYPE`).
  The registry refuses structural field keys (`name`, `type`, `kind`, `code`, `parent`,
  `parentId`, `path`) and a relation between profiles. `ResourceService.orgUnitProfiles`
  lists the profiles of a unit the actor may read; a record's unit now carries its code and
  type label; a create form accepts `defaults[orgUnitId]`. Deleting a unit names every
  resource that still holds its records, profiles included, live or deleted, and a retype
  is refused by a profile limited to other types. `adula:doctor` adds `org.profiles`, and
  `navigation.hidden` no longer reports a `nav: false` profile, which its unit page shows. The
  reference gains the unit page `/admin/org-units/:id` (a tab per profile, created and edited
  in a dialog); systems created earlier copy `inertia/pages/admin/org_units/show.tsx`, the
  structure page, its controller and the route, and `components/ui/resource-form.tsx` keeps
  a profile's unit fixed.

* Organization units carry a code (#250, ADR 057 §3). The kit migration adds `org_units.code`
  (1–32 characters without spaces, compared without case) with a unique index for one code
  per system. The organization module may declare `orgUnitCode: { unique: 'type' }` instead;
  `node ace adula:resource:migration org_units` then writes the project migration that
  replaces the index, refusing to run while units share a code in the new scope.
  `OrgUnitsAdmin.setCode` sets or clears a code (`409 E_ORG_CODE_TAKEN`, `422 E_ORG_CODE`) and
  logs `{ from, to }`; `create` accepts a code and a retype keeps codes unique per type.
  `adula:doctor` adds `org.code_scope`. The tree, unit pickers and the structure screen show
  the code; the screen gains «رمز الوحدة» (`POST /admin/org-units/:id/code`) and a code field
  on creation. Systems created earlier copy the structure page, its controller and the route.
* «رجوع» no longer brings back the record the user just left (#264). When a deferred-props
  response arrived as the user went back, Inertia had already checked the page and swapped the
  left record in again over the restored one, adding its address to the history. The shell's
  `inertia/components/superseded_visits.ts`, called by `inertia/layouts/default.tsx`, ends such
  a response as cancelled once the address it reloaded is no longer the browser's; new systems
  and `adula:ui add shell` deliver it. `@inertiajs/react` and `@inertiajs/core` are both 3.7.1,
  so the router runs on the one core the application imports: with two copies the interceptor
  never reached it, and react 3.7.0 kept the router on core 3.7.0, without 3.7.1's escaping of
  `<` in the server-rendered page JSON. Upgrading a system made earlier: set both packages to
  3.7.1, then run `node ace adula:ui add shell` (with `--preview` if you changed the shell).
* The workspace shell is installed and upgraded through `adula:ui` (#245, ADR 007 addendum).
  `node ace adula:ui add shell` writes the layouts and the shell components they import, each
  a target in an explicit allow-list (`SHELL_FILES`, file by file, never a directory). It
  records their hashes in `ui.lock.json` and refuses to overwrite a customized file until it is
  reviewed with `--preview` and accepted with `--accept`. It also refuses a target outside the
  list, a symbolic link and a path that resolves outside the application. `add all` stays the
  components. `adula:install` records the shell of a system made by `create-adulajs`, and
  `adula:doctor` reports a changed shell file. The shell reads the company name and logo from
  the system's own `inertia/brand.ts`, so the creator no longer rewrites it, and the creator
  no longer runs prettier on a file `adula:ui` recorded.
  Upgrading a system made earlier: add `inertia/brand.ts` if it has none
  (`export const brand = { company: '<name>', logo: null }`), preview with
  `node ace adula:ui add shell --preview`, merge any shell change you made into the new
  files (the company name the creator wrote into the old layouts now comes from
  `inertia/brand.ts`), delete the old copies, and run `node ace adula:ui add shell`.
  This replaces copying the shell files by hand from a new system.
* Organization unit types are declared (#248, ADR 057 §1). The system's organization module
  declares `orgUnitTypes` (key, Arabic label, optional allowed `parents`, `null` for a root);
  the registry refuses a second declaring module, duplicate or malformed keys and unknown
  parents. Creating or moving a unit refuses an undeclared type (`E_ORG_TYPE`) and a parent
  the type does not allow (`E_ORG_TYPE_PARENT`). The new `OrgUnitsAdmin.retype` changes a type
  when the parent and every child allow it (`409 E_ORG_TYPE_CONFLICT` names what blocks it)
  and logs `{ from, to }`; `OrgUnitsAdmin.types()` lists the declared types for the screen.
  `adula:doctor` adds `org.types` and `org.type_parents`. A system that declares no types
  keeps free text, unchanged. The structure screen offers the allowed types as a list and
  gains «تغيير النوع» (`POST /admin/org-units/:id/type`); systems created earlier copy
  `inertia/pages/admin/org_units/index.tsx`, `app/controllers/admin/org_units_controller.ts`
  and the route from a new system.

* Browser tests switch users deterministically. `browserContext.loginAs` now returns only once
  the session cookie is in the context and the session is stored: @adonisjs/auth 10.1.0 does
  not await that write, so a following `visit()` could go out without the cookie and open as a
  guest. `clearCookies` first closes the context's pages, so a previous user's background
  request (the bell's realtime subscription, a deferred prop) cannot set a guest cookie over the
  next user's. Both races appear in the traces of the intermittent shard-3 failures (the
  overview task counter, dialog_urls). The plugin is `tests/helpers/browser_sessions.ts`, registered after
  `authBrowserClient` in `tests/bootstrap.ts`. New systems get it; systems created earlier
  can copy both files.

* Search matches only the fields the current definition searches (#258). The generated
  `search_vector` keeps the columns of the release that created the table, so a field that
  later stopped being searchable (and was hidden) still matched, revealing which record held a
  word. The stored vector still narrows the rows through its index; the same text over the
  current searchable columns decides the match, and a searched list is counted rather than
  estimated from the vector's statistics.
* Sorting, filtering, searching and grouping refuse a field that a conditional field rule
  covers through a CASL pattern (#244): `fields: ['salary*']` or `['*']` now counts like the
  literal `['salary']`, so the order or membership of rows no longer reveals values the rule
  hides. `canQueryField` matches fields with the ability's own `fieldPatternMatcher`.

* Sign-in is a property of the person (#246, ADR 058). The starter migration
  `1790000004000_users_sign_in` adds `users.sign_in_enabled` (true for every existing user),
  makes `email` and `password` optional and keeps both required for anyone who may sign in.
  `canSignIn(user)` is exported, and every sign-in path refuses a person who cannot sign in:
  password sign-in (the wrong-password answer), password reset, single sign-on («لم يُفعَّل
  دخولك بعد. اطلب من المسؤول دعوة.», never linked, no second account), sessions, MCP, the
  realtime stream, API tokens, impersonation and the second-factor challenge. Workflow and
  assignment recipients, mentions, notification delivery, delegates and administrators skip
  such a person; `RoleHoldersOptions.canSignIn` keeps only holders who can sign in, and the
  workflow `{ manager }` target uses it. `UserSummary.signIn` reports the state and
  `UserSummary.email` stays a string. `adula:doctor` adds `users.person`. Systems created
  earlier copy the migration and the files listed in docs/authentication.md («Upgrading an
  existing system»); until then every user keeps sign-in.
* Related records in the record dialog (#241, ADR 060): a `belongsTo` field declared with
  `related: { label }` shows the newest ten linked records of its resource in the target
  record's dialog, through the actor's own list, with «عرض الكل» (the list filtered by
  `?related[field]=id`, a removable chip) and «إضافة سجل» (the form linked to the record,
  which returns to that record after saving).
  `list()` takes `related: { field, id }`; a parent the actor cannot see answers exactly as a
  missing one (404). `details()` and `record()` return `relatedRecords`. The export now keeps
  the list's `related` filter.

* Applications declare a public surface (#236, ADR 061). `app/modules/<app>/public.ts` holds
  what an application offers the others, and other applications import only that file: the new
  ESLint rule `adula/no-cross-module-import` refuses any other import of another module (alias,
  relative, re-export or dynamic), and new systems enable it. `adula:doctor` warns
  (`modules.boundaries`) about raw queries on another application's tables, with file and line,
  and about an import that `dependsOn` does not declare. `adula:capabilities` lists each
  module's public exports, the catalog names the extension point, `adula:app` scaffolds an empty
  `public.ts`, and managed rule 6 states the convention (run `node ace adula:install`).
  `diagnoseModuleBoundaries` is exported. The reference tasks listener reads orders through
  `orders/public.ts`.
* A linked record the writer may not view is refused like a missing one (#234). Saving a
  `scope.from` child whose parent the writer may not view now answers the same 422 on the
  parent field as a missing or out-of-scope parent, instead of the 403 that named both
  resources (#140); every refused link shows «السجل المرتبط غير موجود أو لا تملك صلاحية عرضه».
  An update that keeps a parent the writer may not view now succeeds and keeps the record's
  unit, as it already did for a deleted or out-of-scope parent.
  `ResourceService` takes a `report` option that receives each refusal caused by a missing
  view permission (resource, field, linked resource, reason, actor id; no record values) and
  defaults to `console.warn`; new applications send it to the application logger. The domain
  architect checks that every role that writes a link can view the linked record (ADR 029).

* Role rule conditions cross one `belongsTo` level (ADR 059): `{ 'plan.clinician': '$actor.id' }`
  or `{ 'employee.facility': 'KHN' }` grant records by a field of the linked record, so an
  application no longer copies that value into its own resource. SQL tests it with `EXISTS` over
  the live (not soft-deleted) target and the record check reads the same record (`loadRelated`,
  now exported), with parity tests on PostgreSQL. Deeper or non-belongsTo paths and unknown
  fields, and deny (inverted) rules on a relation, are refused when the role is saved or its
  module registered; the role screen offers each path as «الخطة › الطبيب». `conditionSql`
  takes an optional resource lookup, and `buildAbility(rules, schemas)` refuses a stored path whose
  target field no longer exists.

* `adula:doctor` checks application pages against the served routes (#235): `navigation.pages`
  fails on a declared page that no GET route serves and, in an application that declares
  pages, on a GET route under `/<module>` that is neither a declared page nor beneath one; in
  an application without pages such a route is a warning, so existing systems keep passing
  after the upgrade. It also warns on a page served only by a route with parameters, and
  `navigation.hidden` warns on a `nav: false` resource that no page shows.
  `diagnoseModulePages` is exported.
* The medical acceptance consumer expects the uniform 422 that AdulaJS has answered since #130
  for a link to an out-of-scope record, and checks that it is identical to the answer for a
  record that does not exist, so it never reveals that the record exists (#232). The core test
  of reference checks asserts the same message for a foreign and an unknown parent. The
  Performance workflow also runs when the consumer's tests change, so such a failure no longer
  waits for an unrelated change to the harness.
* `RoleHolders` answers who holds a role in the organization tree: `at(unitPath, roleKey)` gives
  the active holders assigned at the unit or, failing that, the nearest ancestor unit, and
  `of(userId, unitPath)` the roles a user holds effective there (unit assignments nearest first,
  then deployment-wide ones; none for a disabled user). The workflow engine's
  `{ manager: roleKey }` escalation target now uses the same code, so there is one
  implementation. Exported with the `RoleHolding` and `RoleHoldersOptions` types; documented in
  `capabilities.md`.

* Applications declare their pages and show as one sidebar entry with tabs (#217). `Module.pages`
  lists designed pages (key, Arabic label, a route under `/<module>`, the resource and action
  that show the tab, an icon key); the registry refuses a duplicate key or route, a route
  outside the application, a resource outside it or its dependencies, and an action the
  resource does not offer. `Module.tabs` may order pages and resource lists together by key
  (the others follow in the default order). A resource may declare `nav: false` to leave the menu when a page
  shows it. `ResourceService.applications(actor)` returns each application the actor may
  open with its tabs, its pages first and then its resource lists, and the shell receives it
  as the `applications` prop; `navigation()` keeps its shape. The sidebar, the icon rail and
  the phone row show one entry per application, opening its first tab, and the tabs are the
  administration's row under the header (shared `components/page-tabs.tsx`). Every entry
  opens a page that works: an application without a tab for the user is not shown. Systems
  created earlier copy `layouts/workspace.tsx`, `components/admin-nav.tsx`,
  `components/rail-link.tsx`, `components/shell_navigation.ts` and the new
  `components/app-tabs.tsx`, `components/page-tabs.tsx` and `components/page_icons.ts`
  from a new system.

* Applications may link to other applications (#239). `Module.links` lists shortcuts
  (`{ module, tab?, label? }`: another application, optionally one of its tabs by page key or
  resource name, and an Arabic label that defaults to the target's); the registry refuses an
  unknown application or tab, a link to itself and a duplicate. `ResourceService.applications`
  resolves each application's `links` for the actor, leaving out any whose target the actor
  cannot open, and the shell shows them at the end of the application's tab row. Systems created
  earlier copy `components/app-tabs.tsx`, `components/page-tabs.tsx` and
  `components/shell_navigation.ts` from a new system, and add the `links` labels to their
  `#localizedApplications` in `app/middleware/inertia_middleware.ts`.

* Architecture decisions for a shared organization structure (#218), accepted by the owner, with no code yet: ADR 057 (declared unit types with allowed parents
  and a retype operation, one profile per unit for each application, an optional unit code
  with a declared uniqueness scope, an `orgUnit` field, and structural changes decided two
  levels above the parent) and ADR 058 (sign-in as a property of the person, separate from
  `disabled_at`, activated through the invitation flow, with per-application person
  profiles).

* Dependency security fix: the queue dashboard's `monaco-editor` now resolves `dompurify` 3.5.1
  (GHSA-hrxw-jjj6-2g2j, SAFE_FOR_TEMPLATES bypass, high), so `pnpm audit --prod --audit-level high` passes again.

* Applications integrate instead of duplicating each other (#214). A managed `domain-architect`
  skill owns the project file `docs/domain-model.md` (concepts with one owner application and
  resource, readers, application interfaces, every resource with its record features and
  decision rung, planned pages and applications, and owner decisions with their quoted source),
  and a `domain-review` skill reviews changes against it; `adula:install` ships both. Every new
  application, resource and page climbs a five-rung decision ladder (managed rules 4 and 19,
  `idea-review`), new rule 21 records an "owner decision" only with the owner's words and date,
  and `module-review` and `schema-review` block duplicated values without a registered gap,
  raw reads of another application's tables once declared application interfaces exist, and
  workarounds without a GAPS.md number. New systems get an empty `docs/domain-model.md` from
  create-adulajs; run `node ace adula:install` to update the managed rules and skills.
* `adula:doctor` checks the domain model (#215): the `domain.model` finding fails when a
  registered resource is missing from the Resources table of `docs/domain-model.md`, or when a
  concept does not name exactly one owner resource, or when the file lacks those tables. A
  system without the file is warned, not failed, so an upgrade keeps its doctor run green until
  the architect writes the model (a proposal awaiting the owner's approval).
  `assessDomainModel`, `diagnoseDomainModel` and `DOMAIN_MODEL_PATH` are exported.
* `capabilities.md` describes role assignment per organization unit (#216): a role assigned in
  a unit (`user_roles.org_unit_id`) applies only to scoped records of that unit and its
  descendants, grants nothing on central resources and no privileged field level, and how
  workflow recipients and `{ manager: roleKey }` escalation find role holders. The catalog
  lists the services it omitted (`OrgUnitsAdmin`, `TwoFactor`, `BulkActions`, `Dashboards`,
  `NotificationChannels`, `SyncJobs`, `PrintTemplates`, `LookupsAdmin`, `SequencesAdmin`,
  `CloudBackups`, `Assistant` and others), and a test fails when `adula` exports a value that is
  neither a catalog service nor in an explicit exception list with its reason.

## 2.6.0 — 2026-12-02

* Notifications lead to where the reader acts on them, and back. A notification may name a
  page (`{ link: { kind, id? } }`) besides a record: a new task, an approval and an approval
  due soon or overdue open the task in «مهامي» (`/my-tasks?task=<id>`, which finds the task
  outside the first page or among the closed ones); an import, a failing webhook, a
  delegation, a backup warning and the setup test open their pages. Opening through
  `/notifications/:id/open` marks it read and returns to the notifications page, also from a
  new tab, an e-mail and the bell's «عرض». The whole row is the link, and a task already
  closed shows its state. Additive migration `notification_links` (`link_kind`, `link_id`);
  `notify`/`notifyWithTemplate` take a `NotificationDestination`, `NotificationTarget` gains
  an optional `link`, `Notification` gains `link` and `href`, `MailSender` messages gain
  `open`, and the registry `ResourceSurface` closes into the notifications page for `return=notifications`.

* Dependency security fixes; `pnpm audit` reports no known vulnerabilities again. `cross-spawn`
  ^7.1.2 (command injection on Windows, critical, through `@adonisjs/ally`) and the queue
  dashboard's `react-router` ^7.18.7 (denial of service and prototype pollution) by override.

* The refusal page at an administration address no longer shows that section's tabs to a
  non-administrator (such as «رموز API» at `/admin/tokens`). The browser test now waits for
  the page to render before counting, so it fails on the tabs instead of passing before
  React mounts.

* The `@adonisjs/mail>nodemailer` override is removed: `@adonisjs/mail` 10.4.1 accepts
  nodemailer 10 itself and resolves the patched 10.6.1 (#71).

## 2.5.1 — 2026-11-29

* Dependency security fixes; `pnpm audit` reports no known vulnerabilities. New applications
  inherit them through the creator. `@adonisjs/mail` 10.4.1 with nodemailer ^10.6.1 (SMTP
  address parsing and AUTH advisories), `shadcn` 4.23.1 (MCP SDK 1.32, undici 7.30,
  systeminformation, fast-uri, ip-address, `@hono/node-server`), `eslint` 10.16.0 (minimatch
  11), and the queue dashboard's `hono` ^4.13.16 by override. Transitive `qs`, `zod` and
  `minimatch` resolve to patched releases.

## 2.5.0 — 2026-11-29

* The release API check compares types in canonical form, so the order TypeScript prints
  union and object members in is no longer a breaking change. A minor release may list
  reviewed additive changes to existing exports, with their reasons, in
  `packages/adula/api/reviewed-changes.json`; 2.5.0 lists the fourteen it makes
  (`docs/releasing.md`).
* A `belongsTo` field can limit which viewable targets it may newly link: `choices: { where }`
  takes role-rule conditions on the target, such as `{ active: true }` (#116). The form options
  and `GET /resources/:r/options/:field` list matching targets only, and a create, a changed
  value or an amended copy of a cancelled document outside them is refused with 422 on the
  field (`errors: [{ field, rule: 'choice' }]`). Module code (`systemSave`) and imports may
  keep a link outside the choices (owner decision). A record already linked to a target that
  no longer matches keeps it and still saves unchanged; filters and reads are not limited. The suppliers fixture adds an active flag on
  supply categories and a supplier's primary category (fixture migration `1792100000000`).
  `pnpm check:api` reports `Field` as changed: one optional member, so existing definitions
  are unaffected.
* Create-form defaults can be dynamic, and date fields have a range (#115). `default: 'today'`
  on a date field and a function default `({ actor, today, timeZone }) => value` (sync or
  async) are evaluated per create and per create form instead of when the definition loads;
  they have no column default. `date` and `datetime` take `min` and `max`: a canonical value,
  `'today'` or, on datetime, `'now'`. A user's save outside them is 422 on the field (rules
  `date.afterOrEqual` and `date.beforeOrEqual`); module code (`systemSave`) and imports bring
  dates as they were. Relative limits are checked on a create (an amended copy included) and
  on a changed value only, so an unchanged older value never blocks an edit. The message shows
  the limit in the configured calendar and digits (a datetime in the system time zone). The
  editor sends the limits resolved for today and the date picker (Gregorian and Hijri)
  disables the days outside them, except the record's own stored value on edit. A required
  belongsTo whose actor can choose one record already starts on it. `today` is the day in the
  system time zone: `ResourceService` takes a `timeZone` option (UTC by default) and new
  systems pass `adulaConfig.timeZone`; an existing system adds `timeZone: adulaConfig.timeZone`
  to the `ResourceService` options in its `app/services/adula.ts`. The suppliers fixture adds
  supplier evaluations as the consumer (fixture migration `1792200000000`). `pnpm check:api` reports `Field` and `ResourceField`
  as changed (date limits, the function default; `ResourceField` never carries a function)
  and the new types `DateConstraints`, `DefaultContext` and `DefaultFunction`; it also lists
  `CloseNotePolicy`, `DecisionOutcome` and `WorkflowDecisionForm`, whose printed literal union
  only changed order (`'required' | 'optional'`).
* New systems type the API serializer's pagination metadata with `LucidPaginatorMetaData`
  from `@adonisjs/core/types/transformers`. `@adonisjs/http-transformers` 2.3.3 (resolved by
  any fresh install of `@adonisjs/core` 7.5) made the old `SimplePaginatorMetaKeys` typing
  fail `tsc` in `providers/api_provider.ts`; this is the upstream starter fix (starter-kits
  `d37ba5d2`). Existing systems apply the same three-line change to that file.
* `adula:resource:snapshot` no longer refuses a `belongsTo` or `manyToMany` field that links
  a table whose create-migration runs later (#99): it keeps the field (and any composite
  `unique` key naming it) out of the create-migration and writes a deferred migration,
  `<timestamp of the latest target create-migration>_link_<name>` in the target's folder, that adds it right
  after the target table exists, NOT NULL included. `migration:run` then succeeds on a fresh
  database without editing the generated files. Self-references stay in the
  create-migration; a cycle defers only the relation of the create-migration that runs
  first. A later run rewrites the pending deferred migration, and `adula:doctor` counts its
  fields as part of the table.
* `adula:resource:snapshot` and `adula:resource:migration` keep every type-specific key of a
  field in the embedded definition, not only the lookup `group`: a string's `format` and
  limits, numeric limits, `options`, the attachment's `accept`, `maxSize`, `multiple` and
  `max`, and the relation target and join table (#98). Shared presentation keys
  (`sortable`, `filterable`, `permissionLevel`) stay out.
* `ResourceAddition` has an `addVersion: true` key (#138): `alterResourceTable` adds the
  standard `version integer NOT NULL DEFAULT 1` column of a resource that gained
  `version: true` (existing rows start at version 1; replaying it is harmless), and
  `adula:resource:migration` now writes this key instead of a separate SQL statement.
  Migrations generated by 2.3.0 to 2.4.0 keep working unchanged. The `resources.schema`
  check of `adula:doctor` names the missing `version` column and the command to run.
* Resource hooks receive `existing` (the stored record, `null` on create), `changes` (the
  changed field keys), `system` (module-code write) and `reason` in `HookContext`, so
  `beforeSave` / `afterSave` compare with the stored values and tell a user write from
  `systemSave` or `rehome` without a query (#134).
* A unique field can ignore letter case (#137): `unique: { ignoreCase: true }` on a string,
  text, email, url or phone field creates a partial unique index over `lower(column)`, so
  `AB-1` and `ab-1` are a 409 `E_DUPLICATE` naming the field, while the stored value keeps
  its letters. Upsert imports match such a field without case and the dry run reports
  case-only repeats in a file. Arabic has no letter case, so Arabic values are compared
  exactly as before. On an existing table `adula:resource:migration` writes the index
  (`uniqueIgnoreCase` in `ResourceAddition`), `adula:doctor` reports it while missing, and
  the migration stops with the values to resolve while live rows already differ only by case.
* `createResourceController` lets page and Inertia visits reach the application's exception
  handler instead of answering its errors as JSON; `Accept: application/json` clients still
  get `{ error: { code, message } }`. The reference handler (and new applications) render
  the new `errors/forbidden` page for 403 and `errors/not_found` for 404 on such visits;
  existing applications add the same negotiation to their project-owned
  `app/exceptions/handler.ts` to show their pages. A foreign-key failure whose row is still
  referenced is 409 `E_HAS_DEPENDENTS` naming the referencing resource, apart from the
  generic 422 `E_RELATION`, and a 23503 a trigger raises itself keeps the trigger's message;
  `databaseError()` maps PostgreSQL constraint failures (#139).
* Sequence fields keep imported numbers and have a fixed pattern (#136). `systemSave` with a
  `reason` stores an explicit value in a sequence field (an import keeps `OLD-17`) when no
  other record of the resource holds it, deleted ones included (409 `E_DUPLICATE`); without
  a reason it stays 422 `E_FIELD_NOT_WRITABLE`, and users still cannot write one. The new
  field option `sequenceFormat` (for example `'ORD-{YYYY}-{0000}'`) sets the issued pattern
  with a counter per year; the year follows the new `ResourceService` `timeZone` option,
  which the starter sets from `config/adula.ts`. A kept number in the sequence's own
  pattern moves the counter past it, so the next create gets the next pattern value. The
  numbering administration lists the current year's counter (`ORD.2026`) with its next
  number. Without `sequenceFormat` numbers are issued as before (`ORD-000042`). Existing
  systems pass `timeZone: adulaConfig.timeZone` to `new ResourceService(...)` and to
  `new SequencesAdmin(...)` in their own `app/services/adula.ts` and sequences controller.
* A user update validates the merge of the stored record and the submitted values, after
  loading the authorized record: `PATCH /resources/:name/:id` with only the changed fields
  and the `version` saves them and keeps the rest, and an unknown or out-of-scope id answers
  404 before any validation error. A stored value a custom validator derives anew is the
  actor's write and needs their field permission (#131).
* A soft delete (single, inline or bulk) is refused with 409 `E_HAS_DEPENDENTS`, naming the
  dependent resources and their counts, while live records reference the record through a
  belongsTo (dependents the user may not view are «سجلات أخرى», unnamed and uncounted; a
  new link locks its target for share, so a concurrent delete counts it); restoring a record
  whose belongsTo parent is deleted is refused with 409
  `E_PARENT_DELETED`. Resources gain `hooks.beforeDelete` and `hooks.beforeRestore`, whose
  context (`LifecycleHookContext`) has the `HookContext` shape (#133).
* A cancel can require and store a reason: `cancel: { requireReason: true, reasonField }` on a
  submittable resource answers 422 on the `reason` field (`E_VALIDATION_ERROR`) to a cancel
  without `{ reason }`, stores the reason in the declared `string` or `text` field (not
  copied by amend) and keeps it with the activity entry, which now returns `reason` (null on a
  cancel for a viewer who may not read the reason field). The
  resource description gains `requireCancelReason`; the cancel dialog asks for «سبب الإلغاء»,
  marked required or optional, shows a refusal under it, and asks before discarding a typed
  reason; the activity log shows it. Bulk cancel takes one reason for every selected row,
  stored per row and refused at the field before any row runs when it is required. The
  options apply to submittable resources only, where the cancel transition exists (#135).

* A write that links a missing, deleted or unviewable record answers 422 naming the field
  instead of a bare 404 `E_NOT_FOUND`: a new or changed `belongsTo` value, the parent of
  `scope: { from }`, and newly added `manyToMany` targets (`E_VALIDATION_ERROR`, with
  `errors: [{ field, message }]` for JSON clients, like other field errors). An unchanged
  scope parent that was deleted or moved out of the writer's scope no longer blocks editing
  the record. A user write of a scoped resource without a unit is 422 «الوحدة التنظيمية
  مطلوبة» on `orgUnitId` (was `E_REQUIRED` with no field), and a new unit that does not exist
  or lies outside the writer's scope is 422 on `orgUnitId` instead of 404 (#130). An import
  row refused on a field reports that field's message instead of «Validation failure».

## 2.4.0 — 2026-11-20

* AdulaJS UI is shadcn/ui on Radix throughout (ADR 055, #168). The workspace sidebar is
  shadcn Sidebar (the provider follows the user's `shell.sidebar` preference; three modes,
  the top layout, the header above the sidebar and no keyboard shortcut are unchanged), the
  list and every other framework table are shadcn Table, and the sidebar, long dialog bodies
  and administration tab row scroll inside shadcn Scroll Area. `@adula/ui` adds `sidebar`,
  `use-mobile`, `avatar`, `alert-dialog`, `scroll-area` and `collapsible`; `slider` and `breadcrumb` are now
  the stored upstream files, `user-avatar` composes Avatar and `confirm-action` composes
  Alert Dialog, with the same props. `UPSTREAM.json` records every upstream file's hash, the
  registry test verifies them, and a new test refuses native controls, tables, sidebars and
  scrollbar styling in the registry and the copied shell outside documented exceptions.
  Existing systems install the new items, add the eight `--color-sidebar*` lines to
  `inertia/css/adula.css` and copy the shell from a new system; selectors that changed are
  listed in ADR 055.

## 2.3.2 — 2026-11-19

* Development server: Back or Forward to a page could leave it empty at the right address.
  The page links its stylesheet and `app.tsx` imports the same address as a module; Vite
  answers it with CSS or JavaScript by the Accept header but without `Vary: Accept`, so the
  browser cache, which Back and Forward use without asking the server, could hand the
  stylesheet to the module import. The reference application's `vite.config.ts` now adds
  `Vary: Accept` to stylesheet answers in development, and a browser test covers it.
  Applications from `create-adulajs` get it with their `vite.config.ts`; an existing
  application's `vite.config.ts` is its own, so it copies the `varyStylesByAccept` plugin.

## 2.3.1 — 2026-11-18

* Releases are faster and automated (ADR 054). Merging a version bump on `main` releases it
  after the owner's approval; `pnpm release:prepare patch|minor|major` sets every version and
  dates the CHANGELOG, and refuses a bump too small for the public API change. After
  publication `release.yml` checks npm and creates the tag and the GitHub release, and a
  re-run skips archives already published. CI runs in parallel jobs with the browser suite
  in four shards per theme; the genuine upgrade test starts from the newest earlier
  published version instead of 1.2.0.
* `@adula/ui`: a create or record dialog opened while the page's deferred props (the «مهامي»
  badge) were still loading could be replaced by the dialog's standalone page, losing its
  form. A dialog's address no longer carries deferred props still loading.

## 2.3.0 — 2026-11-14

Minor release by the owner's decision: the requests of milestone 2.3.0 (#150 to #162), the
owner's review of the workspace shell, appearance and occasion themes, mail settings in the
interface and one clean-close rule for every dialog. It also carries the security hardening
and fixes prepared on 2026-11-04 as 2.2.1, which was never published. The workspace gets
one full-width header, a collapsible sidebar, a top layout, dark mode, «مهامي» beside the
bell and administration sections with tabs; users get profile pictures and a personal
overview; administrators get guided storage and mail setup, mail settings, appearance and
occasions, encrypted downloadable and cloud backups, Excel import and export and an
optional AI assistant. All public API changes are additions (`pnpm check:api`: 114 new
exports, none removed; existing types gain fields only, such as the avatar URLs and
`UiPreferences.layout`). It adds the additive migrations `1770000000051`,
`1770000000054_cloud_backups`, `1770000000055_ai_assistant` and
`1770000000056_appearance`, and the dependencies `sharp` 0.35.5, `read-excel-file` 9.3.12,
`write-excel-file` 4.1.1 and `fflate` 0.8.3, approved by the owner.

Behaviour that changes on upgrade, so read it first:

* A scoped create or update by a user without an organization unit answers 422
  `E_REQUIRED` naming the unit instead of 404; an unknown or out-of-scope unit stays 404.
  System writes keep 422 `E_ORG_UNIT`.
* Publishing a shared saved view requires update permission on the resource. Views shared
  earlier by users without it stay private to their authors.
* Self-service delegation is limited to users on the delegator's organization path; users
  without a unit cannot delegate until they are placed in one. Existing delegations stay.
* Task due dates must be real calendar days (422 `E_ASSIGNMENT_DUE`).
* The starter's impersonation needs a written reason: `POST /admin/users/:id/impersonate`
  without one answers 422 `E_IMPERSONATION_REASON`.
* `adula:resource:migration` exits 1 when a standard column other than `version` is missing.
* A manyToMany whose targets are all soft-deleted reads as empty; a required one then
  needs a live target before the record can be saved.
* A custom actor loader passed to `RecordCollaboration` should accept `load(id, db)` and
  read on that connection, as `ActorStore` does.
* Resource lists, their exports and `GET /api/v1/resources/:resource` show the newest records
  first when no sort is chosen (`created_at` descending, then `id`; owner decision 27); they
  were in ascending id order. A sort the user picks still wins, and a resource keeps another
  order with the new `defaultSort` option. API clients that page without `sort` see the new
  order; a cursor from the old order is refused (422 `E_CURSOR`), so restart from the first
  page.
* The workspace has one header across the full width, with the sidebar and the page below
  it (ADR 049, owner decision 20). The brand and the only sidebar trigger sit in the
  header's start segment above the sidebar; a rail on the sidebar's edge also toggles it,
  and the hide button is gone. Each user chooses in the account menu whether collapsing
  leaves icons (the default) or hides the sidebar («عند طي القائمة: أيقونات / إخفاء كامل»,
  preference `shell.sidebarCollapse`). From the large breakpoint the page area, not the
  document, scrolls, so its scrollbar is on the left in Arabic.
* The home page is a personal overview; users may hide and reorder its widgets. Dashboard
  widgets appear on it only with `overview: true`.
* «مهامي» is no longer a sidebar entry: it is an icon with the open count beside the
  notification bell.
* The administration's sections, such as «الإعدادات» and «الأشخاص والصلاحيات», are sidebar
  entries, and each
  section's pages are a row of tabs under the header, one tab and one URL per page (owner
  decision 22). «دعوة مستخدم» opens a dialog over the users list; `/users/invite` opens the
  same dialog there.
* The default theme stays light. Each user may choose dark or the device setting from the
  account menu, and the choice is stored per user (`settings` scope `user`, key
  `preference.<key>`, no migration). `PUT`/`DELETE /account/preferences/:key` are refused
  while impersonating.
* A dialog asks before closing only when something changed: an untouched dialog, or one
  whose values were changed back, closes at once on Escape, the close button, «إلغاء» or a
  click outside (ADR 016, owner decision 23). The shared `Dialog` compares its inputs, text
  areas and selects; any other state must be declared with the `value` prop or
  `useDialogValue`, and the `data-dirty` attribute is no longer read.
* A request that needs a signed-in user now flashes «سجّل الدخول للمتابعة.» instead of the
  English unauthorized message.
* create-adulajs no longer asks for a company identity; `--identity` stays optional and the
  identity is recorded as pending. Scripts that run it without `--yes` and with piped input
  now answer the remaining questions from stdin instead of failing at once.
* Mail settings saved in «الإعدادات ← البريد» win over `SMTP_*` and `MAIL_FROM_*`, and apply
  to the web, worker and scheduler without a restart; `MAIL_SETTINGS_SOURCE=environment`
  makes the variables win again. The SMTP password is sealed with `APP_KEY`, so rotating
  `APP_KEY` requires entering it again; until then sending fails with
  `password_unreadable`.
* A test e-mail send is refused with 422 `E_MAIL_NOT_CONFIGURED` when the mail
  configuration is incomplete; a failed send answers 502 `E_MAIL_TEST_SEND` with one fixed
  sentence per reason. In production `SMTP_HOST` and `MAIL_FROM_ADDRESS` are required and
  the SMTP user name and password must be set together, unless the settings are stored in
  the interface.
* The assistant's administration takes an OpenRouter API key, write-only, with change and
  delete; the provider address is no longer a form field. `PUT /admin/assistant` refuses
  `baseUrl` with 422 `E_AI_INPUT`; tests and proxies set the address on the server through
  `assistantSettings.save(actor, { baseUrl })`, which still clears the stored key.
* Import accepts Excel workbooks (`.xlsx`, first sheet) as well as CSV, and the list export
  offers Excel; the export audit records `format`.
* In tests, the cache and queue prefix is `<name>-test:<DB_DATABASE>`, so test runs on
  different databases no longer clear or take each other's Redis keys.
* API tokens belong to administrators (owner decision 26): «رموز API» moves from the account
  menu to a tab under «الإعدادات» at `/admin/tokens`. The `/api/v1` bearer API refuses a
  token whose owner is not an administrator with 403 `E_TOKEN_ADMIN_ONLY`, so integrations
  that use a non-administrator's token stop working; their rows stay and are revoked from
  the user's administration page. `/account/tokens` answers 403 to non-administrators and
  redirects administrators to the new address (308 for `POST` and `DELETE`).

### Added

* Workspace layouts (#153, #154, ADR 049): the sidebar collapses to an icon rail (module
  groups keep an icon from the project-owned `components/module_icons.ts` and a tooltip with
  their name) or hides, and the choice survives a reload. Administrators may switch the
  system to a top layout with one drop-down menu per module and may let each user choose
  their own layout. «ترتيب القائمة…» in the account menu reorders entries per user, with
  «استعادة الترتيب الافتراضي». The header shows the registry `Breadcrumb` of the current
  page.
* Dark mode (#155, ADR 049): every color is a token with a dark value, including the new
  `success`, `warning`, `info`, `popover` and `destructive-foreground` tokens; a unit test
  checks the contrast of every text and surface pair in both themes and refuses hard-coded
  colors. Printed documents stay light. `pnpm test:browser:dark` runs the browser suites in
  the dark theme.
* «مهامي» beside the bell (#156) counts through `Assignments.openCounts()`, the same code as
  the list, so the badge and the list agree.
* Administration sections (#157): `components/admin_sections.ts` declares the sections and
  their pages; the sidebar shows the sections and the page shows their tabs, which wrap onto
  further rows (`TabsList wrap`) instead of hiding a tab.
* Per-user preferences (ADR 049): `definePreference`, `UserPreferences`,
  `PreferenceDefinition`, `isPreferenceSetting`, `PREFERENCE_PREFIX`,
  `PREFERENCE_MAX_BYTES`, `NavigationLayout`, and the optional `UiPreferences.layout` and
  `layoutUserChoice`.
* Profile pictures (#158, ADR 050): users set a picture on the account page and
  administrators on the user page. It appears wherever a person does: the account menu,
  comments, mentions, assignments, activity, workflow history, delegations, user pickers and
  the users table. Pictures are PNG or WebP, at most 1 MB and 512 pixels, framed in the
  browser and re-encoded without metadata on the server; every signed-in user may see them.
  A replaced or removed picture loses its row and file (the owner's exception to ADR 047).
  New `@adula/ui` items `user-avatar`, `slider` and `sortable-list`.
* Personal overview (#159, ADR 050): each user shows, hides and orders the home widgets by
  dragging, with the keyboard or with buttons, and can restore the default; widgets the user
  may not see never appear. Dashboard widgets join with `overview: true`.
* Appearance and occasions (ADR 053, owner decision 19): «الإعدادات ← المظهر والهوية» sets
  the company name, a logo, the sign-in and guest home texts and the primary colour, and
  schedules occasion themes with their own colour, logo and banner for a date range, such as
  the national day. A colour is saved only when it reaches 4.5:1 in both themes. The
  workspace and guest headers show the saved identity and today's occasion. New `Appearance`
  service and settings under `appearance.*`.
* Mail settings in the interface (ADR 020 amended): the «البريد» tab of «الإعدادات» saves the
  SMTP server, port, security, user name and sender in the setting `mail.smtp`, with a
  write-only password (`PUT`/`DELETE /admin/settings/mail/password`), a readiness summary and
  a test send. Every change is an activity in `core.mail` that names the changed fields,
  never a value.
* Long dialogs (ADR 016 amended): the `@adula/ui` item `long-dialog` keeps the title and the
  actions fixed while only the body scrolls with a visible scrollbar, in widths named as
  Tailwind's (`lg` to `5xl`, default `xl`). Record, account, administration, import, overview
  and picture dialogs use it, and record forms keep their actions in its fixed footer.
* One clean-close rule (ADR 016, owner decision 23): the registry `Dialog` takes a `value`
  prop, and `useDialogValue(value)` and `<DialogValue key value />` declare state that is not a
  plain control. A test refuses hand-made dirty tracking, and a browser sweep opens and closes
  every reachable dialog untouched.
* Entity dialogs have their own address (ADR 016, owner decision 30): the `@adula/ui` item
  `dialog-param` (`useDialogParam`, `useEntityDialog`) opens a create, edit or show dialog
  from `?new=1` or `?edit=<id>` with a client-side visit. Back closes it over the same page,
  a reload or a shared address opens it again, and an unknown or forbidden value is dropped
  from the address with nothing shown. Delegations, webhooks and inbound sources, print and
  message templates, occasions, lookups and organization units use it; confirmations,
  one-setting edits, one-time secrets, step flows and logs keep no address, and a test flags
  a new dialog that is neither. What users see change with it: a save refreshes the list
  first and then closes the dialog; message templates, organization units and lookups keep
  the dialog and its draft open when the server refuses a save; a new lookup value replaces
  the dialog's history entry, so Back after saving leaves the page instead of reopening it;
  and the print template editor opens at once with a loading body while its template is
  fetched.
* Encrypted backups to download, Google Drive and OneDrive (#160, ADR 051): «النسخ
  الاحتياطي» in the administration creates an `.adulabackup` archive (AES-256-GCM frames
  keyed from `BACKUP_ENCRYPTION_KEY`), offers it for download for 24 hours or uploads it
  through OAuth (PKCE, `drive.file` or the OneDrive app folder), on demand or on a daily or
  weekly schedule. Refresh tokens are sealed and never reach the browser; every action
  needs `manage all`, is refused while impersonating and is audited under `core.backups`.
  `backup:seal` and `backup:open` convert between a snapshot and an archive. These copies
  never count as the offsite snapshot of ADR 023. **The Google Drive and OneDrive
  destinations are experimental in 2.3.0:** they have not been verified against real
  accounts (the tests use local fakes of both APIs), and ADR 051 stays proposed.
* Excel import and export (#161, ADR 043 and 046 amended): `xlsxImportAdapter` and
  `guardXlsx` (zip consistency, real inflated sizes, UTF-8 XML without DOCTYPE, row, cell
  and shared-string limits before parsing), an Excel template next to the CSV one, and
  `?format=xlsx` on the export with the same rows, limit and audit. Workbooks are
  right-to-left with a bold header; formula-looking text is neutralised as in CSV.
* AI assistant (#162, ADR 052): optional, through an administrator-supplied OpenRouter key
  sealed with `APP_KEY`. It reads with the signed-in user's permissions through the tool
  runner shared with MCP and proposes changes that run only after the user confirms them;
  write proposals are off by default. New `core.ai`/`use` permission, sealed `ai.*`
  settings, per-user rate and daily token limits, usage records and the daily
  `adula:assistant:prune`. `createOutboundRequester` guards outbound requests with a capped
  response body.
* Guided setup (#150): the storage, identity, background services, backup and external
  sign-in guides of «الإعداد الأولي» are numbered steps with copyable variable names and
  commands. New `@adula/ui` item `copy-button`.
* Guided mail setup (#152, ADR 020 amended): provider presets (Gmail and Google Workspace,
  Zoho, Amazon SES, Mailgun, SendGrid, other), environment lines to copy, readiness by
  variable name and readable reasons for failed test sends. New exports
  `classifyMailFailure`, `MailFailure` and `MailFailureReason`.

### Security

* Comments, follower notifications, closing tasks, deciding approvals, opening the next
  approval step, delegating and escalating check access on their own transaction, so many
  concurrent requests can no longer exhaust the connection pool and stall the application.
* Deleting a comment replaces its text in the notifications it produced and stops their
  pending deliveries; editing one replaces the earlier excerpt. Migration `1770000000051`
  adds `notifications.comment_id` and withdraws the text of comments deleted before the
  upgrade (one pass over notifications). Messages already sent by e-mail or another channel
  cannot be recalled.
* Tag suggestions name only tags of records the user may view.
* An upsert import looks for the matching record only among the records the importer may
  update; a value held outside that reach fails as a duplicate, as in create mode.
* Record activity entries of an update name only the fields that changed, and only the
  fields the reader may read; entries stored earlier are narrowed when read.
* My tasks counts, and the starter's task badge, include only items on records the user can
  still read. Projects that copied `app/middleware/admin_middleware.ts` need the updated file.
* The delegate picker lists only users on the delegator's organization path, and an
  out-of-path delegate is refused like an unknown user.
* A colleague's shared saved view is not listed to a reader when it sorts, filters or
  searches on a field that reader may not query.
* A related record the reader may not view, or a soft-deleted one, shows as «سجل غير متاح»
  in details, lists, CSV export and printing instead of by its id; record details name the
  organization unit; manyToMany values list only live targets.
* Closing a record returns only to a page of the same application.
* Starter: impersonation asks for a reason in a dialog and logs the reason, IP address and
  user agent, and its end with how it ended and its duration. The user page no longer
  preselects a role, asks a dedicated confirmation before granting a role with full
  administration and groups access-ending actions apart.
* Mail settings: the SMTP host must resolve outside private networks unless
  `WEBHOOKS_ALLOW_PRIVATE=true`, link-local and metadata addresses are always refused, the
  connection is pinned to the checked address with the certificate verified against the
  name, and an unencrypted connection is allowed only to an internal relay. The password
  is cleared when the host changes, and control characters and header delimiters are
  refused in every field. Test sends are limited to five per 15 minutes per administrator.
* Appearance logos are PNG, JPEG or still WebP recognised by their bytes, re-encoded within
  a pixel budget so nothing of the original survives, and served with their stored type,
  `nosniff` and a sandbox CSP; SVG is refused. Only an administrator can open a logo that is
  not yet saved or belongs to an upcoming or ended occasion.
* The cloud-backup OAuth callback no longer forwards the provider's `code` and `state` in
  the redirect after a connection.
* `guardXlsx` reads cell references with a strict XML reader, so character references,
  prefixed attributes, comments, CDATA and processing instructions cannot hide rows or
  columns from the size limits.

### Fixed

* Opening, switching or closing a dialog never shows the top progress bar (owner decision
  29). Three closing visits now pass `showProgress: false`: closing a record dialog after a
  change, closing a record dialog loaded by its own address (`resource-surface`), and closing
  the invitation page (`users/invite`). Opening and switching dialogs make client visits or
  background requests, and refreshes after a dialog's action (`router.reload`, as in
  «مهامي») are asynchronous, so neither shows the bar; a browser test covers each of them,
  over the alerts and failed-flows pages too. Page navigation keeps the bar with the same
  delay and colour.
* The product's Arabic name is «أدولا», not «عدولة» (owner decision 28): the reference
  shells' brand fallback and mark letter («أ»), the browser tab title without
  `VITE_APP_NAME` (`inertia/app.tsx` and `<title>` in `inertia_layout.edge`), the default
  `MAIL_FROM_NAME` and the npm READMEs («أدولا (AdulaJS)»). The creator now rewrites the
  `>أدولا<`, `أ` and `VITE_APP_NAME || 'أدولا'` anchors, and also the `<title>` in
  `resources/views/inertia_layout.edge`, a required anchor, to the company name (escaped as
  plain text). Applications it generates show their company name and mark as before; their
  initial tab title, «AdulaJS» until now, also becomes the company name.
* Record dialogs open over the list without re-rendering the page or breaking its
  transition (owner decision 25, ADR 035). The dialog paints at its final size with its
  footer from the first frame. Lists fetch the create form once idle, and a record's view
  on hover or focus, so an opening rarely waits. A prefetched view's body mounts one frame
  after the dialog's first paint: the first «إضافة» of a long form went from 270–810 ms to
  under 100 ms on a cold browser. The focus stays on the dialog until the body takes it,
  so «إلغاء» or «إغلاق» never takes it. Locking the page's scroll pads the side the
  scrollbar is on, so opening and closing no longer shift the page sideways. After a save,
  the list returns with the new record first (owner decision 27).
* Signing in, starting impersonation or ending it no longer signs the user out when a request
  the browser sent just before (a deferred prop, the bell, a dialog's view) is answered after
  it: the session middleware records the replaced session id (by its handle, kept ten
  minutes). For a minute a request carrying it is refused (409 `E_SESSION_REPLACED`), and one
  already in flight when it rotated is refused if it reads or keeps its own answer if it
  writes; neither writes the old session back nor sets its cookie. The user's own sign-out in
  flight across the rotation also ends the session that replaced its own, so the browser is
  signed out as asked; an automatic sign-out of the replaced session does not. A write in
  flight across a rotation loses any flash message it set, since its session is not written.
  The refusal is never cached or framed, and links only to this host. A session an
  administrator revokes still ends at once.
* A write's success message is no longer lost when a background JSON read (a dialog's
  related lists, a view fetched ahead of a click) reaches the server between the write and
  its redirect: the starter's session middleware leaves flash messages for the page they
  belong to.
* Editing a record no longer fails with 404 because an unchanged belongsTo points at a
  deleted or out-of-scope record (#130, #132).
* `adula:resource:snapshot` and `adula:resource:migration` keep the group of lookup fields
  (#98); the deprecated snapshot command refuses relations to tables created later (#99);
  `adula:resource:migration` adds the `version` column when a resource gains
  `version: true` (#138).
* Writing a scope-inheriting child without view permission on its parent is refused with a
  message naming both resources, and `adula:doctor` and `adula:install` warn about such
  roles (#140). Navigation hides a resource a role reads only through title-field rules
  (#141). `adula:install` finds the administrator role by its key and names a new one
  «مدير النظام» (#143).
* Two users saving the tags of one record at once no longer fail with a duplicate-value
  error (#122).
* Open manual tasks past their due date report an overdue SLA state (#128); impossible due
  dates are refused (#127).
* Record dialogs keep the list mounted under them and refresh its rows after a save
  (#100, #105), keep the sidebar in place in RTL (#101), let the form fill the dialog
  (#102), open anchored to the top (#103), keep their header in view and focus the first
  invalid field (#118) and return to the page that opened them (#119), restoring the list's
  tab and scroll position. The list under a dialog reads its filters from the list URL.
* Lists render the selection column with their first rows (#108), scroll with the workspace
  (#109), use Arabic counts that agree with their number and name row actions by the record
  title (#110), report exact counts below 1000 rows (#111), keep Latin codes in order and
  align integers in RTL fields (#113), focus selects on click and search long Arabic lists
  ignoring letter variants (#114), and preselect the only allowed belongsTo choice (#115).
* Starter: the signed-in user is shared as `account` (`user` stays as a deprecated alias,
  #146); the activity log shows Arabic names, record titles and changed fields (#142);
  `/admin/users` reads `q` (#144); the two-factor dialog focuses the code field (#145); the
  development guide says to open 127.0.0.1 (#107).
* A notification sent while a closing tab handed its stream to another tab no longer stays
  out of the bell counts of the open tabs (ADR 034).
* The overview shows a loading state until a deferred count arrives, and a failed task count
  shows a recoverable error instead of loading forever (#159).
* The guest pages show a flash message once instead of twice, and use the workspace's brand
  and header pattern.
* File pickers in the import and profile-picture dialogs no longer show the browser's
  native English control: the new `@adula/ui` item `file-input` shows «اختيار ملف», the
  chosen file name and «تغيير الملف», keeps the native input labelled for keyboard and
  tests, and a test refuses visible native file inputs.
* The users table of the starter's administration wraps long names, e-mails, roles and
  units and scrolls inside its own frame, so it no longer overflows the page at desktop
  widths.
* A sent invitation shows its confirmation once.
* `pnpm check:release --artifacts` no longer fails with `spawnSync tar ENOBUFS` now that
  the creator template exceeds 1 MiB.
* `backup:restore-test` picks its sample record among registered resources, so attachments
  of other owners (profile pictures) no longer fail the drill.
* create-adulajs (#151): ADR 018 amended; the creator's questions are the directory, the
  company name and the administrator e-mail. It refuses a template whose shell lacks the
  company mark, and every rewrite of the template is required, so a changed template fails
  the creation instead of producing a system that does not compile.
* On a phone, the print templates, message templates and failed workflows pages fit the
  screen again, and the «قالب جديد» dialog opens on screen instead of to the side over a dark
  page. Their tables scroll inside their own frame, but the actions column's visually hidden
  heading (absolutely positioned) escaped that frame's clipping and widened the whole page
  to the table's width, since 2.2.0. The frames are now positioned (`relative`), as the
  shadcn `Table` wrapper is.
* A saved company name of 30 characters shows in full, on two lines, in the workspace header
  beside the expanded sidebar. Its second line fitted by less than half a pixel, so Chromium
  on Linux, which measures the text slightly wider, wrapped it to a cut third line. The gap
  between the company mark and the name is now `gap-2`, which leaves the name 4 px more.

### Upgrade

Projects own the starter's files; upgrades do not rewrite them. Merge them from a new
`npm create adulajs` application:

* Run the migrations (`1770000000051`, `1770000000054_cloud_backups`,
  `1770000000055_ai_assistant`, `1770000000056_appearance`).
* Merge the `.dark` block and the new tokens into `inertia/css/adula.css` by hand:
  `adula:ui` writes it only once.
* `node ace adula:ui add dialog long-dialog tabs breadcrumb copy-button file-input
  user-avatar slider sortable-list attachment-preview data-table list-filters
  record-collaboration record-assignments record-workflows resource-form resource-surface
  resource-bulk resource-actions resource-dashboard resource-field resource-import
  resource-page resource-value resource-show messages dialog-param` (with the shared
  `field_values.ts` and `list_query.ts`).
* Custom dialogs: remove hand-made unsaved-change tracking and any `data-dirty` attribute;
  declare state that is not a plain input, text area or select with `useDialogValue` or the
  `Dialog` `value` prop.
* Shell and pages: `inertia/layouts/workspace.tsx`, `inertia/layouts/default.tsx`, the new
  `inertia/components/brand-mark.tsx`, `inertia/components/{admin-nav,account-menu,
  notification-bell,ui-settings,invite-user-dialog}.tsx`, the new
  `inertia/components/{preferences,shell_navigation,admin_sections,module_icons}.ts`,
  `inertia/app.tsx`, `inertia/pages/home.tsx`, `resources/views/inertia_layout.edge`,
  `app/middleware/{inertia,admin}_middleware.ts`, `start/{routes,limiter,kernel,scheduler,
  preferences,env}.ts`, `app/services/adula.ts`, `app/controllers/resources_controller.ts`
  (bulk actions in the list props, #108), `inertia/pages/work/my_tasks.tsx`,
  `inertia/pages/account/profile.tsx` and `inertia/components/account/two-factor-card.tsx`.
  Custom pages that read `usePage().props.user` for the signed-in user should read
  `account`.
* Administration: the setup and settings pages with
  `components/{setup-guides,mail-setup,mail-test}.tsx`, `app/services/mail_setup.ts`,
  `config/mail.ts`, the mail settings tab and controller, the appearance page and
  controller, `inertia/pages/admin/users/{index,show}.tsx` (the show page's prop is now
  `target`), `inertia/pages/users/invite.tsx`, `inertia/pages/admin/roles/{index,show}.tsx`,
  `app/controllers/admin/activity_controller.ts` with the new
  `app/services/activity_presentation.ts` and `inertia/pages/admin/activity/index.tsx`.
* API tokens: `start/routes.ts`, `app/middleware/api_auth_middleware.ts`,
  `app/controllers/api_tokens_controller.ts`, the page moved from
  `inertia/pages/account/tokens.tsx` to `inertia/pages/admin/tokens/index.tsx`,
  `inertia/components/{account-menu,admin-nav}.tsx`, `inertia/components/admin_sections.ts`
  and `inertia/layouts/workspace.tsx`. An integration user needs `manage all` for its token.
* Flash messages: the new `app/middleware/session_middleware.ts`, registered in the router
  middleware of `start/kernel.ts` in place of `@adonisjs/session/session_middleware`.
* Rotated sessions: copy and run the migration
  `database/migrations/1790000003000_create_session_rotations_table.ts`, add
  `app/exceptions/replaced_session_exception.ts` and `recordRotation`/`rotationOf`/
  `endSuccessor`/`markSignedOut` in `app/services/sessions.ts`, call `markSignedOut(ctx)`
  after the logout in `session_controller.destroy` and `account_sessions_controller.destroy`,
  and when `admin_sessions_controller.destroy` revokes the administrator's own current
  session, and merge the rotation checks into `app/middleware/session_middleware.ts`.
* Impersonation: `app/services/impersonation.ts`,
  `app/controllers/admin/users_controller.ts`, `app/controllers/session_controller.ts`,
  `app/controllers/account_sessions_controller.ts`. API clients that start impersonation
  must send `reason`.
* Avatars and overview: `app/controllers/{avatars,home}_controller.ts`,
  `app/services/{overview,overview_layout}.ts`, `inertia/components/account/avatar-*.tsx`,
  `inertia/components/overview/customize-dialog.tsx`.
* Backups: `app/controllers/admin/backups_controller.ts`,
  `inertia/pages/admin/backups/index.tsx`. Assistant: `app/controllers/assistant_controller.ts`,
  `app/controllers/admin/assistant_controller.ts`, `app/middleware/assistant_middleware.ts`,
  `inertia/components/assistant/*`, `inertia/pages/admin/assistant/index.tsx`.
* Tests and deployment: `config/{cache,queue}.ts` (the per-database test prefix),
  `tests/bootstrap.ts`, and in `docker-compose.prod.yml` the optional
  `MAIL_SETTINGS_SOURCE` for the application services.
* Backups need `BACKUP_ENCRYPTION_KEY` (base64 of 32 random bytes, kept offline: losing it
  makes every archive unreadable) and a private `backup_files` volume shared by the web and
  worker processes. Google Drive and OneDrive also need dedicated OAuth clients,
  `BACKUP_GOOGLE_CLIENT_ID/SECRET` and `BACKUP_MICROSOFT_CLIENT_ID/SECRET` with optional
  `BACKUP_MICROSOFT_TENANT` (default `common`), registered with the redirect URIs
  `<APP_URL>/admin/backups/oauth/google/callback` and
  `<APP_URL>/admin/backups/oauth/onedrive/callback`. A Google consent screen left in
  testing mode expires refresh tokens after 7 days.
* The assistant needs `core.ai`/`use` in a role assigned across the deployment (an
  organization-scoped assignment does not carry it), the OpenRouter key entered in
  «الإدارة ← المساعد الذكي», and the daily `adula:assistant:prune` in the scheduler.
* Existing dashboard widgets join the overview with `overview: true`.

## 2.2.0 — 2026-10-30

Minor release by the owner's decision: the integration surface, workflow delegation and
SLA, the list layer, new field types, optional languages, SSO and two-factor
authentication, multiple attachments, print templates and security hardening. It adds the
additive migrations `1770000000020`, `1770000000041` to `1770000000046` and `1770000000049`.

`docs/releasing.md` treats a removed or changed export as a major release; these changes
ship in this minor version, so read them before upgrading:

* Administrators with `manage all` must enrol in two-factor authentication before they can
  use `/admin`, API tokens or MCP. A setting turns this off.
* `defineResource` refuses a definition that still sets `customFields`; delete the option.
* `Resource.validator` is optional: code calling `resource.validator.validate(…)` should
  use `resourceValidator(resource).validate(…)`.
* `DATE` columns reach module code and raw queries as `'YYYY-MM-DD'` strings, not `Date`
  objects.
* Generic printing refuses a document above 1000 lines per group instead of cutting it at
  100 (ADR 048).

Fixed: `create-adulajs` formats generated files in batches; on Windows the single `prettier`
command exceeded the command-line limit and stopped setup at step 5. Generated applications
keep the database import in `tests/bootstrap.ts`, which the two-factor test setup needs. `ace
codegen` exits again: `start/realtime.ts` no longer opens the notification listener in warmup
mode, which kept the process, and so the installer or a CI step, waiting forever. The generated
home page title shows the company name again; the stale rewrite also failed the typecheck.
Security updates: `vite` 8.2.4, `dompurify` 3.4.17, `follow-redirects` 1.16.2, `body-parser`
2.4.0 and `zod` 4.6.7 under the job dashboard.

### Integration surface

Minor: new exports only (`pnpm check:api` reports additions). It adds five additive
migrations: `1770000000041_import_modes`, `1770000000042_sync_jobs`,
`1770000000043_notification_channels`, `1770000000044_channel_confirmations` and
`1770000000045_import_leases`. See docs/integration.md and ADR 043.

* **Generated API client.**
  * `apiClientSource` and `apiClientDeclarations` turn the OpenAPI document into one
    self-contained typed TypeScript client (`createAdulaClient`, `AdulaApiError`). It needs
    no package.
  * The client is served per token at `GET /api/v1/client.ts` and `GET /api/v1/client.d.ts`.
  * New command `node ace adula:client [--as-user] [--url] [--output]` writes it under `clients/`.
  * The OpenAPI document gains `operationId`s, list `filters[field]`, sort enums,
    `estimate`, aggregate `filters`/`count`, the amend path, the imports endpoints and an
    `ImportBatch` schema.
  * Actor-filtered documents now leave out fields the caller can never read or write.
* **Imports.**
  * Format adapters (`ImportAdapter`, `csvImportAdapter`, `importFile`, the `adapters`
    option and `registerAdapter`) are the registration point for XLSX. No XLSX parser is
    bundled.
  * Per-resource CSV header templates in Arabic.
  * Dry-run validation with a per-row report (status `validated`).
  * `upsert` mode by a `unique` field (needs the update permission).
  * Bearer API routes under `/api/v1`: imports list, show, create (JSON or multipart),
    start and template.
  * Type note: `ImportBatches` methods now return `ImportBatchRecord`, whose `status` adds
    `'validated'`. Code that assigns their result to the older `ImportBatch` type (kept
    unchanged and deprecated) must switch to `ImportBatchRecord`. `pnpm check:api`
    compares exported names and does not report this.
  * Upsert keeps a record's stored value when its cell is empty; creates treat an empty
    cell as no value.
* **Sync jobs.**
  * `defineSyncJob` and `SyncJobs` define and run them. The scheduler queues runs and the
    worker runs them; run history is kept in `sync_job_runs`, with error categories and
    stale-run recovery.
  * The admin jobs page has a «مهام المزامنة» section with «تشغيل الآن» and history.
    Routes: `POST /admin/jobs/sync/:name/run` and `GET /admin/jobs/sync/:name/runs`.
* **Notification channels.**
  * The `NotificationChannel` interface has in-app and e-mail implementations, and
    `NotificationChannels` dispatches to them.
  * Per-user channel preferences are set on the profile (`PUT /account/notification-channels`).
  * `httpNotificationChannel` is a signed, vendor-neutral SMS/WhatsApp HTTP provider sent
    through the guarded outbound client.
  * The provider is configured under admin settings, with the secret sealed in
    `channels.http` and shown once. Routes: `PUT /admin/settings/channels`,
    `POST /admin/settings/channels/rotate` and `POST /admin/settings/channels/test`.
  * `notifyWithTemplate` keeps its signature. It now skips e-mail for users who turned it
    off, and queues opt-in channel deliveries in the same transaction.
  * New `isSealedSetting`: `channels.*` settings are read-only in the generic settings editor.
  * A phone number is enabled only after a one-time code sent to it is confirmed
    (`POST /account/notification-channels/:key/code` and `…/confirm`, throttled). This adds
    the additive migration `1770000000044_channel_confirmations`.
  * The admin test-message route is throttled.
  * Queued SMS/WhatsApp messages are dropped only when a successful settings read shows
    the provider is off; otherwise they wait, at most 24 hours (then skipped as `expired`).
    Without `{ retired: [...] }`, `NotificationChannels` no longer skips the deliveries of
    a channel that is merely unregistered. Pass the keys a successful configuration read
    proved are off (`HttpChannelSettings.resolve()`) to skip them at once as
    `channel-unavailable`.
  * Numbers saved before confirmation existed count as unconfirmed and must be confirmed
    again. Codes are capped at 5 per channel in 24 hours.
* Imports: workers claim a batch with a lease (additive migration
  `1770000000045_import_leases`), so two workers never process the same batch. This also
  fixes a race that already existed on `main`.
* Sync jobs: handlers must honour `ctx.signal`. Within one worker, a job's next run waits
  until an abandoned handler of that job settles.
* The reference worker now delivers notifications through the channel dispatcher and runs
  sync jobs in a lane of their own.
### Multiple attachments and preview

Minor (ADR 047), no migration. `pnpm check:api` reports `AttachmentSummary` (optional
`preview` key), `Field`, `ResourceEditor`, `createResourceController`, `loadAttachments`
and `summarizeAttachment` as changed because each gains optional members; the
`ResourceService` constructor takes an optional `{ attachments }` too. It also adds new
exports (`attachmentPreview`, `attachmentHeaders`, `AttachmentPreview`,
`AttachmentPreviewOptions`, `MULTIPLE_ATTACHMENT_LIMIT`). Existing code compiles
unchanged.

* An attachment field takes `multiple: true` and `max` (1 to 100, default 10): a `jsonb`
  column of ordered attachment ids. `accept` and `maxSize` apply to each file. Added files
  are claimed like one file (uploader, field, grant record, unit), removed files are
  released, the audit records the id arrays, export lists the file names and import
  refuses the column with an Arabic message.
* `GET /attachments/:id?preview=1` renders png, jpg, gif, webp, pdf and txt inline when the
  extension and stored type agree, with the listed `Content-Type`, `nosniff` and a CSP
  with `default-src 'none'` (sandboxed except PDF). SVG, HTML and other types always
  download. The authorization is the download's. `config/adula.ts` gains
  `attachments: { pdfPreview: true }`; set it to `false` to download PDFs instead of
  previewing them (projects add the key to their own config to change it).
* `@adula/ui`: new `attachment-preview` Dialog; the attachment control handles several
  files (progress, reorder, remove, preview); record details show preview buttons.
  Regenerate consumer UI through `adula:ui`.

### Print templates

Minor (ADR 048), with the additive migration `1770000000049_print_templates`.
`pnpm check:api` reports `Resource`, `ResourceDescription`, `UiPreferences` and
`ResourceChildren` as changed because each gains an optional field (`printTemplates`,
`printTemplates`, `digits`, `related`);
existing code compiles unchanged.

* Resources may declare `printTemplates` (paper, orientation, header/footer, fields,
  line columns and totals); unknown fields are definition errors.
* Administrators create and version templates per resource in «قوالب الطباعة»
  (`/admin/print-templates`) with a safe `{{ }}` language, an allowlist HTML sanitizer
  and a preview on a readable record. Versions are immutable.
* `GET /resources/:resource/:id/print?template=<key>` prints with a template; values are
  read as the printing user, so unreadable fields stay empty. Every print records a
  `printed` activity with the template key, version and format.
* The record page's «طباعة» opens a dialog to choose the template and HTML or PDF
  (registry component `record-print`).
* `ui.preferences` accepts an optional `digits: 'latn' | 'arab'` for printed numbers;
  stored values without it stay valid.
* New `ResourceService.documentLines(name, id, actor, { fields, limit })` reads the line
  groups of a printed document with children()'s authorization, the lines' own relation
  rows, and no silent cut: a print refuses more than `PRINT_LINE_LIMIT` (1000) lines per
  group with 422 `E_PRINT_LINE_LIMIT`. The generic print uses it too, so it no longer
  stops at 100 lines.
* **Behavior change:** the generic print (`/resources/:resource/:id/print` without a
  template) of a record with more than 1000 lines in a group now answers 422
  `E_PRINT_LINE_LIMIT`; before, it silently printed the first 100 lines.
* `PrintTemplates.update` needs `expectedVersion`, the version the editor opened; a
  mismatch (another administrator saved meanwhile) is 409 `E_PRINT_TEMPLATE_CONFLICT`, so
  a concurrent edit is refused instead of silently dropped.
* `PrintTemplates.create` refuses an existing key (409), `update` needs one (404) and keeps
  the stored `active` flag when it is not sent. `recordPrinted` writes the `printed`
  activity; the reference app calls it after the HTML is rendered or the PDF converted.
* `renderTemplateDocument` renders a template for one reader's description; printed
  date-times and the print time use the application time zone (`timeZone`), and Arabic-
  Indic digits apply to `{{id}}`, `{{rowNumber}}` and `{{printedAt}}` too.

### Workflow delegation and SLA

Minor (ADR 044). An additive migration `1770000000046_workflow_delegation_sla` adds
`workflow_delegations`, `workflow_escalations` and six nullable `assignments` columns.
`pnpm check:api` reports `WorkflowStep`, `WorkflowRun`, `WorkflowOptions`, `Assignment`
and `AssignmentOptions` as changed because each gains optional fields; existing code
compiles unchanged.

* Delegation while out of office: `WorkflowDelegations` (create, revoke, list,
  candidates) and the reference pages `/account/delegations` and `/admin/delegations`.
  While a delegation is in force, new approvals open for the delegate on behalf of the
  approver, and the approver's pending approvals can be decided by the delegate. The
  run history records who decided on whose behalf (`onBehalfOf`, `onBehalfOfName`).
  Delegation never widens record access, never lets anyone approve a request they
  submitted, and ends at expiry or revocation (revoking returns the routed approvals to
  the approver). The delegate picker searches names of two characters or more, or an
  exact e-mail address. New message template `workflow.delegated`.
* SLA on approval and decision steps: `sla: { hours, dueSoonHours?, escalate? }` with
  escalation `overdue` (default), `notify` or `reassign` to any recipient or to
  `{ manager: roleKey }` (the approver's manager in the org tree).
  `WorkflowEngine.evaluateSla()` runs from the new `sla:evaluate` command, which the
  reference scheduler runs every minute. It sends one reminder per approval and one
  escalation per overdue step, both recorded in `workflow_escalations`. New templates
  `workflow.sla_due_soon`, `workflow.sla_overdue` and `workflow.sla_escalated`.
  `WorkflowRun.sla`, `Assignment.sla` and `Assignment.dueAt` carry the deadline and its
  state, and My tasks and the record's workflow panel show «في الموعد / يقترب الموعد /
  متأخر».
* Workflow transitions are resolved from the step table (`nextStep`) instead of
  XState. An approval or decision step may now name itself as its next step (it
  reopens). Any other step naming itself is refused by `defineWorkflow`, and the
  engine fails such a run. `WorkflowDefinition.machine` is
  deprecated; it and the `xstate` dependency are removed in the next major version.
* System time zone: `WorkflowOptions`, `AssignmentOptions` and
  `WorkflowDelegationOptions` take an optional `timeZone` (IANA name, default UTC).
  Due dates (`dueOn`) and delegation ranges are calendar days in that zone. Before,
  `dueOn` was the UTC day, so between 00:00 and 03:00 in Riyadh it came out one day
  early. The reference `config/adula.ts` sets `timeZone: 'Asia/Riyadh'`.
* New exports: `WorkflowDelegations`, `slaState`, `createWorkflowDelegationSlaSchema`
  and the types `StepSla`, `SlaEscalation`, `EscalationTarget`, `SlaState`,
  `WorkflowSlaStatus`, `SlaEvaluation`, `WorkflowDelegation`,
  `WorkflowDelegationInput` and `WorkflowDelegationOptions`.
* Reference consumer: the orders fixture workflow declares an SLA on its manager step,
  and `tests/functional/workflow_delegation_sla.spec.ts` covers delegation and SLA end
  to end.
### List layer

Minor: filter operators, server export, bulk actions, restore and dashboards (ADR 046).
No migration. Resource definitions need no change. `pnpm check:api` reports some
existing types as changed: each change is an added optional member or a widened union.
Code that reads a saved view's filter values must now accept operator objects as well
as scalars.

* Filter operators for lists, `aggregate()` and saved views:
  `filters[f][in]=a,b` (1–50 values), `filters[f][gte]` / `filters[f][lte]` (integer,
  money, date, datetime) and `filters[f][empty]=true|false`. Invalid operands are
  422 `E_FILTER`, as for equality filters. New types `ListFilterValue` and `ListFilterScalar`.
* Server export: `ResourceService.export()` and `GET /resources/:resource/export`
  (also under `/api/v1`) write a CSV of the whole filtered set. It uses the list's
  authorization, keeps only the fields the user may read, shows display values and
  guards against spreadsheet formulas (= + - @, also after
  spaces and in full-width forms, and a leading tab or CR). Above `EXPORT_ROW_LIMIT` (5000) rows it answers
  422 `E_EXPORT_LIMIT`. Each export is written to the activity log (`core.exports`).
* Bulk actions: `BulkActions` and `defineBulkActions()`, served by
  `GET`/`POST /resources/:resource/bulk`. Built-in actions are delete, restore, submit
  and cancel; a defined action is an update with fixed values. Each row runs in its own
  transaction, with the user's own permissions checked for that row. The response lists
  the rows that succeeded and the rows that failed, with Arabic messages. At most
  `BULK_ID_LIMIT` (100) rows per request.
* Restore: `ResourceService.restore()` and `POST /resources/:resource/:id/restore`.
  `list(…, { trashed: true })` and `GET /resources/:resource/trash` list deleted
  records. Both are allowed by the user's delete permission, with its conditions and
  organization scope applied to the deleted record. Restore writes a `restore` activity
  and a `<module>.<resource>.restored` event. `describe()` adds `trash`, `exportable`
  and `bulk`.
* Dashboards: `defineDashboard()` and `Dashboards` build indicator pages from
  `aggregate()`, running each widget as the viewer. A widget the viewer cannot read is
  left out. Grouped values come with display labels. The reference app adds
  `/dashboards/:name` and a «لوحات المؤشرات» navigation link when dashboards exist.
* `@adula/ui`: new `list-filters`, `resource-bulk` and `resource-dashboard` items.
  `data-table` adds operator filters with chips, «تصدير النتائج» (server export),
  row selection with a bulk bar and confirmation Dialog, and the «المحذوفات» view
  with «استعادة». Run `node ace adula:ui` to update copied components.
* Reference consumers (test fixtures, ADR 017): the `orders_overview` dashboard and
  the tasks `markDone` bulk action.

### Optional languages

Minor: Arabic stays the base language and every other language is an optional layer
(see docs/languages.md, ADR 041). Resource definitions need no change. Code that
*reads* `label.en` now gets `string | undefined` and must fall back to `label.ar`
(`labelText`); `pnpm check:api` reports `Label` as changed for this reason.

* `label.en` is optional on resources, fields, record and create labels, module lookups
  and modules; `label.ar` stays required. `Label` widens from `{ ar; en }` to
  `{ ar: string; en?: string; [language: string]: string | undefined }`, so existing
  definitions compile unchanged. A label that names a language must give it text
  (`en: ''` is still refused). `label.<lang>` falls back to `label.ar` in pages and in
  the OpenAPI document; lookups without English store their Arabic text in `label_en`.
* Message catalog: new exports `BASE_LANGUAGE`, `arabicMessages`, `englishMessages`,
  `registerLanguage`, `registeredLanguages`, `enabledLanguages`, `resolveLanguage`,
  `languageDirection`, `translate`, `localizeText`, `messageKeyOf`, `clientMessages`,
  `labelText`, `runWithLanguage`, `currentLanguage`, `CatalogMessagesProvider`,
  `installCatalogMessages` and the types `MessageCatalog`, `MessageParams`,
  `TextDirection`, `LanguageInfo` and `LanguageOptions`. `AdulaError` gains `messageKey` and translates its message
  inside a request running in another language; Arabic output is byte-identical.
* VineJS messages answer through the catalog. Rules that previously fell back to
  VineJS's English defaults (for example `required` on resource validators) now answer
  in Arabic, or in the user's enabled language.
* Reference application: `config/adula.ts` (`languages: ['ar']`; add `'en'` to offer
  the bundled English catalog), `start/languages.ts`, an additive `users.language`
  migration (default `ar`), a language card on the profile page (`PUT /account/language`),
  the shared props `locale`, `dir`, `languages` and `messages`, and `<html lang dir>`
  following the user. `start/languages` and `start/validator` now preload before the
  routes. The order-receipts fixture has no `label.en` and is the Arabic-only consumer.
  The 404 and 500 pages, previously English, now read «الصفحة غير موجودة» and «حدث خطأ
  غير متوقع» (English for English users).
* `@adula/ui`: new `messages` registry item (`useMessages()` → `t`, `label`, `locale`,
  `dir`); the generic resource components, dialog, pagination and confirm-action look
  their Arabic text up through it and take `dir` from the page.

### Security hardening

Minor release (semver minor, not a patch): the public interfaces `ActivityEntry`,
`UploadInput` and `HttpPoster` gain optional members, and new exports are added. Operators
must review the new environment variables before upgrading a production deployment.

* Signup: new `SIGNUP_ENABLED`. When unset, self-signup is open only until the first
  administrator exists, then `/signup` returns 404; `true`/`false` is obeyed. Signup
  answers new, registered and invited addresses identically and no longer signs the
  visitor in. OAuth sign-in creates no new users while signup is closed.
* `adula:install` can create the first administrator (`--admin-email`, `--admin-name`;
  the generated password is printed once). If the address already belongs to an account
  and no administrator exists yet, install rotates its password (printed once) and
  removes its sessions, API tokens, unused password-reset links and pending invitations,
  defeating pre-registration takeover. Pass `--keep-password` when you created that
  account yourself; `create-adula-app` setup and `adula:seed` do. Creating or re-securing
  the first administrator requires the application's `#models/user` Lucid model; without
  it `adula:install` stops with an explicit error.
* API tokens are revoked on password reset, password change and administrator session
  revocation. Administrators can list a user's tokens (metadata only) and revoke all of
  them from the user page.
* Login lockout is scoped to (e-mail, client address) with escalating blocks of 1, 2,
  4 … up to 60 minutes after 5 failures, and records a `login_locked` activity. A
  stranger's failures no longer lock the owner out from another address.
* New `TRUSTED_PROXIES` (proxy-addr names, addresses or CIDRs). Unset trusts loopback
  only; `docker-compose.prod.yml` sets `loopback,uniquelocal` for the Caddy hop, and
  Caddy now replaces any client `X-Forwarded-For`. `/health` is throttled per client
  (60/min), except the proxy's own probe.
* Outbound webhooks and workflow HTTP steps: every IANA special-purpose IPv4/IPv6 range
  (including mapped, NAT64 and 6to4 forms) is blocked, DNS is resolved once and the
  connection pinned to the validated address, and redirects are not followed. Private
  or plain-HTTP targets now require `WEBHOOKS_ALLOW_PRIVATE=true` in every environment
  (previously allowed outside production). `last_error` stores only a category (`dns`,
  `connect`, `tls`, `timeout`, `blocked-target`, `http-status:NNN`).
* Printing: the logo is embedded only from a local `public/` image (≤ 512 KiB); remote
  logo URLs are no longer printed, and print HTML carries a restrictive CSP.
* Production Compose: Redis requires `REDIS_PASSWORD` (`--requirepass`; startup fails
  when empty), the backup service runs as `node`, and each service receives only the
  variables it needs instead of the whole `.env`.
* Resources: mismatched filter values return 422 `E_FILTER` and forged cursors 422
  `E_CURSOR` instead of 500; `amend()` requires `create` on inline child resources and
  validates copied lines; workflow `update` steps run the resource validator, hooks and
  optimistic lock. The mention picker no longer matches e-mail prefixes (exact address
  only). Uploads, saved views and invitations made while impersonating record the
  impersonator.

* UI: `@adula/ui` now stores each component exactly as `adula:ui add` installs it, so a
  reinstall reproduces the registry byte for byte. `node ace adula:ui add --preview`
  offers these changes; nothing changes visually in RTL pages:
  * `dialog`: `translate-x-[-50%]` becomes `ltr:translate-x-[-50%]` (next to the existing
    `rtl:-translate-x-[-50%]`).
  * `radio-group`: the indicator's `-translate-x-1/2` becomes `ltr:-translate-x-1/2`.
  * `select`: `data-[side=left]:-translate-x-1` and `data-[side=right]:translate-x-1`
    become `ltr:data-[side=left]:-translate-x-1` and `ltr:data-[side=right]:translate-x-1`.
  * `switch`: the duplicated `rtl:data-[state=checked]:-translate-x-[calc(100%-2px)]` is
    removed; `data-[state=checked]:translate-x-[calc(100%-2px)]` and
    `data-[state=unchecked]:translate-x-0` gain the `ltr:` prefix.
  * The `"use client"` directive is removed from `checkbox`, `command`, `dialog`,
    `dropdown-menu`, `form`, `radio-group`, `tabs` and `tooltip`; Inertia ignores it, and
    shadcn 4.21.0 had stripped it from only some files.
  * In left-to-right pages, a `className="translate-x-…"` passed to `DialogContent` or
    `SelectContent` (popper position) no longer replaces the default offset,
    because the `ltr:` class takes precedence. Pass the matching `ltr:` class instead.
    RTL pages were already unaffected by such overrides.
* Source repository: `scripts/ui-registry.mjs` (`sync`, `prepare`, `register`, `build`,
  `reference`) replaces `sync-ui-registry.mjs`, `prepare-ui-registry.mjs`,
  `register-resource-ui.mjs` and `build-ui-registry.mjs`; `prepare` is idempotent. The
  reference application's `inertia/components/ui` and `ui.lock.json` are no longer tracked;
  the root `build`, `dev`, `typecheck` and `test` scripts generate them from the registry,
  and `pnpm --filter @adula/ui test` fails when a registry file would change on install or
  on another `prepare` run.
  The reference stylesheet registers the generated directory with `@source "../components/ui"`,
  because Tailwind 4 skips gitignored paths; a `@adula/ui` test guards the line.

* Creator: the package is renamed `create-adulajs` (bin `create-adulajs`); new systems
  start with `npm create adulajs my-system` or `npx create-adulajs@latest my-system`.
  `create-adula-app` gets no further versions. The creator's wording calls the created
  project a system (نظام) and the business modules inside it applications (تطبيقات).
* Releases (ADR 040): a `v<version>` tag on `main` triggers `release.yml`, which re-runs
  CI on that commit and publishes the CI-built archives on `latest` with provenance after
  the owner approves the `npm` environment. Removed: `docs/release-readiness.json`, the
  readiness guard in `check-release.mjs`, `pnpm release:status`, `pnpm check:naming`, the
  alpha/next channels, the signed bootstrap scripts, `docs/evidence/` (now
  [docs/releases.md](docs/releases.md)), the acceptance runbook, release packet and other
  1.0 acceptance documents. `check-release.mjs` keeps the manifest, archive-content and
  `SHA256SUMS` checks.
* CI: push builds only `main` (branches run through their pull request), superseded runs
  are cancelled, the job has a 60-minute limit. Dependabot proposes grouped weekly npm
  updates.
* Docs: `docs/implementation-status.md` is a short current-state page; `GAPS.md` lists only
  open capability gaps; operational instructions move to `docs/operations.md`.
* Removed dead code: `tests/feasibility-exercise`, `tests/agent-exercise`, the orphaned
  `resources/index` page of the reference application, `scripts/readme-hero.mjs` (the
  banner SVG stays) and `packages/adula/bench/list_save.ts`.
* Operational commands ship in the `adula` package (`adula/commands`): `adula:outbox`,
  `adula:runtime:health`, `adula:uploads:prune`, `adula:restore:reconcile`,
  `backup:create`, `backup:restore-files`, `backup:restore-test`, `backup:verify` and
  `backup:verify-snapshot`, with unchanged names, flags and behaviour. They still use the
  system's own `#start/env`, `#start/modules` and `#services/*` (`events`,
  `upload_pruning`, `backup_snapshot`, `backup_publish`, `initial_setup`), and resolve
  `@aws-sdk/client-s3`, `@adonisjs/cache` and `@nemoventures/adonis-jobs` from the system.
  New systems no longer receive copies under `commands/`, and now also get
  `adula:uploads:prune`, which the creator had not copied. In an existing system the
  packaged command runs even when a local copy with the same name remains under
  `commands/` (only `node ace list` shows the local copy); delete those copies.
  `adula:worker` and `adula:seed` stay in the application.
* `adula:ui` recognizes the `inertia/css/adula.css` entry whatever its quotes and
  spacing (prettier writes `@import './app.css';`), so re-running it no longer prepends
  the `@layer` and `@import` lines again; a missing `@layer` line is restored on its own.

### Applications in a system

* New `node ace adula:app <name> --label-ar=<Arabic> [--label-en=<English>] [--dry-run]`
  scaffolds an application (a module under `app/modules/<name>`): the module definition,
  one example resource with its migration, model, validator, factory and security contract,
  default roles `<name>_manager` and `<name>_user` (seeded by `adula:install`), a smoke test
  under `tests/functional/<name>/` and the registration in `start/modules.ts`. Names must
  be slugs of at most 40 characters; reserved framework names (`RESERVED_APP_NAMES`) and
  existing applications are refused. `--dry-run` prints the plan and writes nothing.
* Administration screens for lookups (`/admin/lookups`) and sequences (`/admin/sequences`).
  Administrators add values to a group (Arabic label required, English optional), edit
  labels, reorder, disable, enable and delete them. Keys never change; a value used by
  stored records cannot be disabled or deleted, and a value a module declares cannot be
  deleted. Sequences move forward only. Every change is recorded in the activity log
  (`core.lookups`, `core.sequences`). New exports: `LookupsAdmin`, `SequencesAdmin`,
  `formatSequence` and their types; `sequence()` output is unchanged.
* Wording: the deployment is the system (النظام) and each business area an application
  (تطبيق) in the framework's Arabic text, the reference UI, the agent rules and skills, the
  issue forms and the docs. Code identifiers and routes are unchanged. New
  [docs/applications.md](docs/applications.md) explains adding an application, what
  applications share and how a system integrates with other software, with a "leave
  requests" example checked by a test fixture.

### SSO and two-factor authentication

Minor release: new core exports (`TwoFactor`, `createTwoFactorSchema` and related
constants and types) and the additive core migration `1770000000020_two_factor`. See
[docs/authentication.md](docs/authentication.md).

* Two-factor authentication (TOTP, RFC 6238, through `otpauth`):
  * Enrolment is on the profile page. It offers manual entry of the secret plus the
    `otpauth://` link; QR rendering is an extension point and needs no new dependency.
  * Secrets are encrypted with the application key, and each time step is accepted once.
  * Ten single-use recovery codes are stored with a salt and SHA-256.
  * Password and OAuth sign-in stop at `/login/two-factor`. There is no session user
    until the code passes.
  * Code attempts follow the login lockout rules, plus a ceiling of 20 failures per hour
    per account.
  * Administrators can reset a user's two-factor; this ends the user's sessions and API
    tokens and is audited.
  * New system setting `auth.twoFactorRequiredForAdministrators`, on by default. Users
    with `manage all` must enrol before they can use `/admin` pages, mint API tokens, or
    use their API tokens or MCP.
  * Starting enrolment and linking a provider need a sign-in within ten minutes or the
    current password.
  * **Operators (breaking):** existing administrators are asked to enrol on their next
    visit to the administration area, and their API tokens are refused until they do
    (or until the setting is turned off). When rotating `APP_KEY`, append the old key in
    `config/encryption.ts`, or enrolled secrets become unreadable.
* SSO:
  * New Microsoft Entra ID provider (`MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`,
    `MICROSOFT_TENANT_ID`), using a custom driver on ally's OAuth 2 base. It uses PKCE
    and a nonce and validates the ID token's claims. The e-mail is trusted only for the
    configured tenant, or when the token carries `xms_edov`.
  * Administrators can enable and disable each configured provider (system setting
    `auth.providers.disabled`).
  * Signed-in users can link and unlink provider identities from their profile.
* OAuth fixes:
  * The callback now requires a `state` parameter. Ally accepted a request with neither
    a state cookie nor a state parameter (login CSRF).
  * The provider's error text is no longer shown to users.
  * A token or profile failure no longer answers 500.
  * Disabled accounts are no longer linked.
  * A second identity from the same provider is refused.

### Field types and the definition as the source of truth

Minor: the resource definition is the single description of a resource (ADR 045, see
[docs/resources.md](docs/resources.md)). Existing definitions compile unchanged (apart from the
removed `customFields`);
`pnpm check:api` reports `Field` and `Resource` as changed (new members, `validator` and
`model` optional). `@vinejs/vine` `^4.0.0` becomes a peer dependency of `adula`; every
AdonisJS application already has it.

Added:

* Field types `decimal` and `percent` (`numeric(precision, scale)`, defaults 18/2 and 7/2,
  decimal strings such as `"12.50"`), `email` (trimmed, lower-cased), `phone` (stored as
  `+?digits`, 7 to 15 digits; spaces, dashes, parentheses and Arabic-Indic digits accepted),
  `url` (absolute http/https only), `enum` and `multiSelect` (`options: { value, label }[]`;
  multiSelect is a JSONB array in options order, filtered by "contains") and `manyToMany`
  (a join table `<owner>_<key>` or `table`, value = ascending linked ids, synced by
  difference in the record's transaction, every newly linked record must be viewable).
  New export `joinTable`.
* Field props: `min`/`max` (length on text types, range on integer, money in minor units,
  decimal and percent, count on multiSelect), anchored `pattern`, `format` on string
  (`email`, `url`, `phone`), `precision`/`scale`, `options`, `default` (applied on create
  when the key is absent, prefilled in the create form, column default for scalars) and
  `visibleWhen` (a hidden field is not required and is stored as null, on create and update;
  an update keeps the stored value of a hidden field the actor may not write). `visibleWhen`
  values must be canonical values of the controlling field (enum and multiSelect values
  must be options).
  `defineResource` validates all of them.
* Resource-level composite `unique: [['orgUnitId', 'code']]`: a partial unique index over
  live rows that treats NULLs as equal (`NULLS NOT DISTINCT`); `orgUnitId` is allowed on
  scoped resources. Adding one with `adula:resource:migration` fails while live rows
  already repeat the combination, null members included.
* Role rule conditions on decimal and percent fields take canonical decimal strings with
  exactly `scale` decimals and compare numerically, in CASL and in PostgreSQL alike; ordered
  rules need `buildAbility(rules, registry.all())`. CSV import reads decimal and percent
  cells with thousands grouping (`1,234.5`) and the Arabic decimal point (`٫`); `12,5` is
  refused.
* `adula:capabilities` (and the shipped `agent/capabilities.md`) lists the new types, field
  options and the `unique`, `validator` and `model` resource options.
* Derived validation: `definitionValidator(resource)`, `definitionSchema(resource)` to
  extend it (`vine.create(vine.object({ ...definitionSchema(r), … }))`),
  `resourceValidator`, `isVisible`, `applyVisibility`. `fieldValue` enforces every field
  constraint on every write path (validators, `beforeSave` hooks, `systemSave`): 422
  `E_FIELD_VALUE`. New catalog messages `validation.phone`, `validation.decimalScale`,
  `validation.decimalPrecision`, `validation.relation` and `errors.E_DUPLICATE.fields`.
  Also `FieldValueError`, `canonicalDecimal` and `decimalShape`.
* Schema from the definition: `resourceSchema`, `fieldColumnType`, `alterResourceTable`,
  `schemaDrift`, `resourceAddition`, `describeDrift` and their types. `adula:doctor` gains
  the `resources.schema` check (missing table, columns, unique indexes and join tables;
  different column types). The create-migration snapshot also records `visibleWhen` and the
  resolved `precision`/`scale`, so `resources.snapshots` notices changes to them.
* `node ace adula:resource:migration <name>` writes an additive migration of what the
  table lacks, embedding only the new pieces; types are never changed automatically.
* Editor, OpenAPI, aggregates (`sum` over decimal and percent) and the relation options
  endpoint understand the new types. The fixture module `suppliers` in
  `apps/reference/tests/fixtures` uses every new type.
* `@adula/ui`: generated forms, details and lists cover every new type. The
  `resource-value` item gains `field_values.ts` (pure helpers: decimal parsing and
  display, multi-value state, visibleWhen, safe links) and `resource-field` depends on
  `checkbox` and `badge`. Widgets: decimal and percent inputs accept Arabic-Indic digits
  and `٫`, normalize to the field's scale and show the ٪ suffix (commas only as thousands
  grouping; `1,5` is refused); email, phone and URL inputs (also for `string` with
  `format`) are LTR and render as `mailto:`, `tel:` and safe http(s) links with
  `rel="noopener noreferrer"`; enum is a Select; multiSelect a labelled checkbox group
  shown as badges; manyToMany a multiple picker over the relation options search, shown
  as record titles. Create forms are prefilled with declared defaults. visibleWhen hides
  fields live, in inline rows too, resolves chains to a fixed point and compares values
  canonically like the server; a hidden field is not submitted. Lists filter enum and
  multiSelect through a Select and manyToMany through the relation filter, with tabular
  decimal and percent columns. New catalog keys `ui.field.decimalPlaces`,
  `ui.field.noDecimalPlaces`, `ui.field.selectedCount`, `ui.field.chooseRecords`,
  `ui.field.selectedIn`, `ui.field.removeRecord`, `ui.field.required`,
  `ui.validation.decimal`, `ui.validation.decimalScale` and `ui.value.percent`.
* ADR 045 (definition as the source of truth) and the field reference in
  [docs/resources.md](docs/resources.md).

Changed:

* `Resource.validator` and `Resource.model` are optional. Without a validator, writes use
  the derived one; a declared validator still replaces it. AdulaJS never reads `model`.
  Type-breaking for code that calls `resource.validator.validate(…)` directly: use
  `resourceValidator(resource).validate(…)`, which falls back to the derived validator.
* `adula:resource` and `adula:app` no longer write a validator, Lucid model or factory;
  `adula:resource --validator` and `--model` opt in.
* A unique violation, single or composite, stays 409 `E_DUPLICATE` and now names the
  fields: «هذه القيمة مستخدمة في سجل آخر: <الحقول>».
* String fields enforce their 255-character column length as a 422 validation error
  instead of a database error.
* Constraints apply to stored records too: after adding `max`, `pattern` or another
  constraint to an existing field, or with the new 255-character limit, an edit of a legacy
  row whose value violates it fails with 422 until the value is corrected.
* Inline child rows do not edit many-to-many links: the editor omits a child's manyToMany
  fields and an inline payload's values for them are ignored, so saving a parent never
  clears its lines' links.
* `visibleWhen: { field: null }` on a multiSelect controller matches no selection (null or
  an empty list), in the server and the generated form alike.
* Adding `visibleWhen` to an existing required field: the doctor's `resources.schema`
  check reports a `NOT NULL` column the definition lets be empty (`SchemaDrift.notNullColumns`),
  and `adula:resource:migration` drops the constraint (`ResourceAddition.dropNotNull`; only
  relaxes, `NOT NULL` is never added). Until then a save that hides the field is 422
  `E_NOT_NULL` naming the field (catalog `errors.E_NOT_NULL`, `errors.E_NOT_NULL.field`)
  instead of a 500.
* Submittable resources: unique indexes, single and composite, exclude cancelled documents
  (`WHERE deleted_at IS NULL AND doc_status <> 2`), so an amended copy keeps the unique values
  of its cancelled original; two live documents still conflict (409). Existing indexes are
  reported by the doctor (`SchemaDrift.staleUnique`) and recreated by
  `adula:resource:migration` (`ResourceAddition.recreateUnique`: dropped and created again in
  the same migration). `ResourceUniqueIndex` gains `excludeCancelled`.
* Decimal and percent values sent as JSON numbers of magnitude `Number.MAX_SAFE_INTEGER` or
  more, or with more than 15 significant digits, are refused with 422 (catalog
  `validation.unsafeNumber`, asking for a string) instead of being rounded silently.
* Amend-by-copy also copies the manyToMany links of inline lines (within the actor's field
  permissions), and newly linked manyToMany targets are checked with one query per field.

Deprecated:

* `adula:resource:snapshot`: it still rewrites a pending create-migration and prints a
  notice; use `adula:resource:migration` after the create-migration ran.

### Calendar days in every time zone

Fix: node-postgres read a `DATE` column as a JavaScript `Date` at the server process's
local midnight, so raw Lucid queries reported the previous day east of UTC (for example
`2026-09-18` became `2026-09-17T21:00:00.000Z` with `TZ=Asia/Riyadh`). `adula/provider` now
registers a `DATE` parser on every PostgreSQL connection, so every query, including module
code and raw Lucid queries, returns the stored `YYYY-MM-DD` text unchanged. This fixes the date
failures seen when the server process ran at UTC+3. The Hijri date picker opens on the
viewer's local today rather than the UTC one.

Changed (breaking for code that reads dates directly): module code and raw queries now
receive `DATE` columns as `'YYYY-MM-DD'` strings instead of JavaScript `Date` objects at
local midnight, and `date[]` columns as arrays of such strings. Resource values were
already calendar strings and are unchanged.

### Documentation

Docs only; no code or API change (the TSDoc comments added to
`packages/adula/src/resource/types.ts` change no type).

* **Tutorial.** docs/tutorial-leave-requests.md builds a leave-requests application from
  `npm create adulajs`: `adula:app`, a resource with enum, date, decimal, attachment and
  `visibleWhen` fields, default roles, a workflow with approval, delegation and SLA, list
  filters and saved views, and a dashboard. Every step was run in a system created from
  the local creator.
* **Generated `defineResource` reference.** docs/reference/define-resource.md lists every
  resource option, field prop and field type with its type, default and description. It is
  generated from the TSDoc comments of `types.ts` by `pnpm docs:reference`
  (scripts/define-resource-reference.mjs, TypeScript compiler API). `pnpm check:api` and
  `tests/release/define-resource-reference.test.mjs` fail when the page is stale or an
  entry has no description.
* **Arabic documentation.** docs/ar/ holds Arabic versions of the documentation map,
  installation, initial setup, applications, resource definitions, languages,
  authentication and the tutorial.
* **npm landing pages.** The `adula` and `create-adulajs` READMEs were rewritten with an
  Arabic summary, a minimal example, the feature list and links to the guides.
* **Link check.** `tests/release/docs-links.test.mjs` (part of `pnpm test:release`) fails
  when a relative link or `#anchor` in docs/ or docs/ar/ does not resolve. A stale link in
  ADR 020 to the removed evidence archive was replaced with a note, and stale statements
  were corrected: two-factor availability in business-features.md, the typed API client
  and optional languages in implementation-status.md, and `timeZone` in the languages.md
  configuration example.

### Removed

* The `customFields` resource option. It had no screen, no API and no consumer: it only
  created a `custom_fields` JSONB column that nothing read or wrote. `defineResource` now
  refuses a definition that still sets it (true or false) with an error that names the
  removal, so an upgrade is never silent; delete the option from the definition. No
  migration drops the column: an existing `custom_fields` column stays in place with its
  data, and a create-migration generated before the removal still compiles and replays
  unchanged. `Resource` loses `customFields`, `adula:capabilities` no longer lists it and
  `adula:doctor` no longer compares it. The option can return later with a real consumer.

## 2.1.0 — 2026-10-17

Minor release: new defaults for the copied interface and a refreshed README. No API or
migration changes; existing applications keep their project-owned styles until they
reinstall UI.

* UI: the default theme uses the shadcn/ui neutral palette (`oklch` values) instead of the
  green identity, and the default font is IBM Plex Sans Arabic
  (`@fontsource/ibm-plex-sans-arabic`) instead of Noto Sans Arabic. `adula:ui` installs the
  new font package; a company font from `create-adula-app --identity` now falls back to
  IBM Plex Sans Arabic. Project-owned `brand.css` overrides are unchanged. PDF printing
  keeps the server's Noto Sans Arabic.
* README: an animated banner (`docs/assets/adulajs-hero.svg`, generated by
  `node scripts/readme-hero.mjs`), AdulaJS introduced as a TypeScript framework for
  business applications, and a "Built with" section.

## 2.0.0 — 2026-10-15

Major release: the project is renamed to **AdulaJS** (ADR 039, #78). No features are
added. Upgrade 1.x applications with the three steps in
[docs/upgrade-2.0.md](docs/upgrade-2.0.md).

* Packages: `@adula/kit` becomes `adula` and `@adula/create-app` becomes
  `create-adula-app` (bin `create-adula-app`). `@adula/ui` keeps its name. New
  applications start with `npx create-adula-app@latest my-app`.
* Public API: `KitError`, `KitAbility`, `KitActor`, `KIT_VERSION` and `withKitDatabase` are
  renamed `AdulaError`, `AdulaAbility`, `AdulaActor`, `ADULA_VERSION` and
  `withAdulaDatabase`. The lint rule `adula/no-kit-patching` is `adula/no-core-patching`
  and also covers `node_modules/adula`.
* Upgrade: `npx create-adula-app@latest upgrade` rewrites a 1.x application without
  booting AdonisJS; the new `node ace adula:upgrade` renames the recorded migration
  history in one transaction, renames `KIT_GAPS.md` to `GAPS.md` and the managed
  AGENTS.md block, then runs pending migrations. Doctor names the command while 1.x
  history remains.
* Migrations: core migration files drop the `kit_` prefix (timestamps and bodies
  unchanged). New migration `1770000000016_adulajs_names` renames the authorization and
  notification functions and triggers, the notification channel (`adula_notifications`),
  the `adula.version` setting and processed listener names (`adula.*`).
* Files: the routes preload is `start/adula_routes.ts`; the gap log is `GAPS.md`;
  managed markers are `<!-- adula:start -->` / `<!-- adula:end -->`.
* HTTP: outgoing webhooks send `User-Agent: adula-webhooks` and workflow `http` steps
  `adula-workflows`. Receivers that filter on the 1.x values must accept these;
  signature headers (`X-Adula-*`) are unchanged.
* Release gate: `latest` accepts 2.x under ADR 038's owner-authorization rule. CI runs
  the genuine upgrade from the published 1.2.0 and the new `pnpm check:naming` gate.

## 1.2.0 — 2026-10-01

Minor release: workspace and realtime changes decided in ADR 034 and later. 1.0.1
and 1.1.0 were not published separately; their changes below ship in 1.2.0, so
upgrading from 1.0.0 applies all three sections and the additive kit migrations 011 to
015. Stable publication after 1.0.0 needs the owner's authorization of the exact
version (ADR 038).

* Realtime: the tabs of one browser share one notification stream (#36). Visible tabs
  elect a leader with a Web Lock; the leader holds the stream and relays each signal to
  the other tabs over a `BroadcastChannel`, and a waiting tab takes over when the
  leader closes or stays hidden. Browsers without these APIs keep one stream per
  visible tab. See ADR 034. Projects with a copied `notification-bell.tsx` need the
  updated component.
* Workspace: one "My tasks" page for tasks and approvals (#35), with tabs for all open
  items, items waiting for my decision, assigned tasks and closed items. Approval and
  decision steps are decided in place; `/approvals` redirects there and keeps its JSON
  inbox. `Assignments.mine()` takes `kind`, and the optional `Assignment.canDecide` and
  `AssignmentPage.approvals` are new.
* Workspace: the sidebar puts daily work first, then collapsible module groups
  (optional `ResourceNavigation.moduleLabel`), and one administration entry with a failure badge;
  links follow permissions (#34). See ADR 036. Projects with the starter's workspace
  layout, `admin-nav`, My tasks page or assignments/workflows controllers need the
  updated files; `pages/work/approvals.tsx` is removed.
* UI: records open in a dialog over the mounted list (#31). The list's view and edit
  links call `openRecord()` (new registry component `resource-surface`), which reads the
  record once from `GET /resources/:resource/:id/view`; closing returns to the same list
  with its query, loaded rows and scroll, and refreshes rows only when the record
  changed. Saving an edit shows the details in the same dialog. On a direct record URL,
  children and activity arrive in one deferred request (`ResourceService.details()`);
  `ResourceService.record()` serves show, children and activity together. See ADR 035.
  Projects with copied `data-table`, `resource-form`, `resource-page` or `resource-show`
  need the updated components.
* Integrations: signed inbound webhooks (#30). Administrators add sources with a
  generated, rotatable secret; senders post to `POST /webhooks/in/<key>`, the HMAC over
  the raw body is verified before anything is stored, deliveries are deduplicated and
  raised as `inbound.<key>.<event>` through the outbox, and the delivery log can raise
  one again. A body already received from a source is refused under any delivery id or
  event name (`dedupeBody`, on by default), form-encoded deliveries get 415, updates
  change only the fields given, and deliveries are kept for 90 days
  (`InboundWebhooks.pruneDeliveries()`, scheduled daily). Additive migration
  `1770000000015_kit_inbound_webhooks`. See ADR 037. Projects need the starter's route
  with both limiters, controller, scheduler entry and shield exception.

## 1.1.0 — not published separately; included in 1.2.0

Minor release: additive APIs and additive kit migrations
(`1770000000011_kit_managed_assignments`, `1770000000012_kit_role_keys`,
`1770000000013_kit_notification_targets`, `1770000000014_kit_upload_grants`). See ADR 029,
030, 032 and 033.

* Resources: `ResourceService.systemSave()` writes a record for module code through the
  validator, hooks, lookup/relation/attachment checks, versioning and the audit trail,
  without the actor's role rules. The activity entry records the reason (#44).
* Resources: `scope: { from: '<belongsTo>' }` makes a scoped record inherit its
  organization unit from its parent before authorization. The form hides the unit
  picker, and `ResourceService.rehome()` moves the children after the parent moves
  (#45). Projects with a copied `resource-form` need the updated component.
* Resources: `title: ['field', ...]` names a record wherever it is referenced. The
  default is the sequence and the first text field, and a lookup shows its Arabic label.
  Titles are read under the viewer's field access. Relation cells and pickers, My tasks
  (`recordTitle`) and the approvals inbox use them instead of a raw lookup key or `#id`.
  `ResourceService.titles()` returns them for module pages (#47, #32). Projects with a
  copied `resource-value` need the updated component.
* Resources: `/resources/<name>/create?defaults[field]=value` opens the create form
  pre-filled. Only visible form fields are used, related records must be viewable and
  lookups active, and saving validates as usual (#48). Projects with a copied
  `resource-form` need the updated component.
* Workflows: a `decision` step offers named outcomes, for example approve, reject and
  return. Each outcome names its next step, which may be an earlier step, and may
  require a comment. The approvals inbox renders one button per outcome. The submitted
  document stays locked: a decision never edits it (#42). Projects with a copied
  `record-workflows` need the updated component.
* Security: the ESLint rule `adula/no-system-save-in-controllers` keeps `systemSave`
  and `rehome` out of controllers and routes, and managed AGENTS rule 10 says so.
  Existing projects can enable the rule in `eslint.config.js` and run `adula:install`
  to refresh the managed rules.
* Assignments: «تم الإنجاز» and «إلغاء المهمة» open a dialog for a closing note, kept
  with the task. Each application makes the note optional (default) or required with
  `new Assignments(..., { closeNote })`. Managed tasks
  (`Assignments.create(..., { managed: true })`) close with the record through
  `Assignments.close()`, or by hand only with a note. Both closes are recorded in the
  activity log (#51). The starter "My tasks" page and `app/services/kit.ts` changed.

* Resources: a `user` field type stores a user id (foreign key to `users`, `RESTRICT`).
  Choices are active members of the record's unit or its ancestors, searched by name;
  saving checks the same rule. Lists and details return `{ id, fullName }` without the
  e-mail. The field filters, sorts, imports by id and accepts create defaults.
  `systemSave(..., { chooser })` checks a user chosen by a person against that person's
  scope (#28). Code that switches exhaustively over `Field['type']` needs the new case
  (`pnpm check:api` also reports `createResourceController` and `ResourceEditor`,
  whose types include it; `SettingScope` only prints in a new order). Projects
  with copied `data-table`, `resource-field`, `resource-form` or `resource-value` need
  the updated components. See ADR 032.
* Authorization: role rule conditions accept `'$actor.id'` (`ACTOR_ID`) on user fields,
  `createdBy` and `updatedBy`, for example `{ inspector: '$actor.id' }`. It is resolved
  per actor and bound as a query parameter; `buildAbility` and `conditionSql` refuse an
  unresolved placeholder. The starter role screen (`inertia/pages/admin/roles/show.tsx`) offers «المستخدم الحالي» for those fields.
  A placeholder on any other field, even one written without `RolesAdmin`, stays
  unresolved and the rule is refused. Hosts that build actors themselves call
  `resolveActorConditions` (#29).

* Roles: a stable, unique `roles.key` (additive migration `1770000000012_kit_role_keys`;
  existing identifier-like names such as `administrator` become their key).
  `RolesAdmin.create` accepts a key and `setKey` assigns one once. Workflow `{ role }`
  recipients resolve by key first and by display name for compatibility, so renaming
  a role no longer detaches its workflows, and the `workflows.roles` doctor check warns
  about references that match only a display name. The starter role screens show and
  set the key (#25). Projects with copied `admin/roles` pages need the updated pages.
* Notifications: an optional `{ resource, recordId }` target (additive migration
  `1770000000013_kit_notification_targets`). `notify()` and `notifyWithTemplate()`
  accept it, and the kit's collaboration, assignment and workflow notifications pass
  it. `NotificationsAdmin` returns the target with its link only while the resource is
  registered, and `open()` marks the notification read and returns the link; the
  record page authorizes the reader. Notification e-mail receives the target so the
  host can append an absolute link (#38). `Notification` gains the nullable `target`,
  so code that builds it needs the member; the new parameters are optional.
* Resources: optional bilingual `recordLabel` (the singular noun, for example «حساب»)
  and `createLabel` (the full button text, for example «مهمة جديدة»). Generated pages
  say «إضافة حساب» on the create button, «إضافة حساب» / «تعديل حساب» as the form title
  and «تمت إضافة حساب» after saving; resources without them keep «إضافة سجل».
  `adula:resource` scaffolds a `recordLabel` (#37). `ResourceDescription` and
  `ResourceEditor` gain the nullable `recordLabel` (and `createLabel` on the
  description), so code that builds these objects itself needs them; `pnpm check:api`
  therefore also reports `Resource` and `createResourceController`. Projects with
  copied `resource-page` or `resource-form` need the updated components.
* Attachments: `grantUpload()` lets module code allow one user to upload to one
  attachment field of one record without a role rule, for ten minutes by default and
  one hour at most (additive migration `1770000000014_kit_upload_grants`; only the token
  hash is stored). The starter upload endpoint accepts the token as `grant` and takes
  the grant's resource, field and unit; type, size and the pending-upload limit still
  apply. The upload binds to the granted record only, through the module's own write.
  Issuing and using a grant are recorded in the record's activity log. `UploadInput`
  gains the optional `grant`. See ADR 033 (#43). Projects with a copied
  `attachments_controller.ts` need the updated controller to use grants.
* Generators: `node ace adula:resource:snapshot <name>` rewrites the definition
  embedded in a resource's generated create-migration from the registered resource
  while that migration is still pending. A migration that already ran is refused with
  the advice to add an expand migration. `adula:resource` and the `resources.snapshots`
  doctor check point to it (#20).

* Modules: `lookups` (rows by group) and `defaultRoles` (key, name, permission level,
  rules) on a module definition. `adula:install` applies them through `seedModules`:
  missing lookup rows are inserted, a default role is created when no role holds its
  key, and a keyless role with the same name adopts the key. Existing rows and roles
  are never changed, so administrator edits survive. Rules are validated like the roles
  screen, and the registry refuses invalid or duplicate keys (#26).
* Resources: `ResourceService.aggregate()` counts and totals records grouped by up to
  three fields under the same authorization as `list()`: role rules and organization
  scope filter the rows, and grouping, totals, filters and conditions are refused on
  fields the actor may not query. It is served at `/resources/<name>/aggregate` and
  `/api/v1/resources/<name>/aggregate` and described in OpenAPI. `canQueryField` is
  exported for module services (#27).
* Gaps: `adula:gaps report` prints, for each KIT_GAPS.md entry without an `Issue:`
  line, a link that opens the kit's gap form prefilled with the masked entry, and
  lists the required fields still missing. Nothing is sent: the developer reviews and
  submits the form, then records `Issue: #<number>`. New projects get a KIT_GAPS.md
  template with the form's fields (Package, Needed by, Tried, Blocked because, Proposed
  kit change, Reproduction, Acceptance, Workaround, Issue). Managed AGENTS rule 17 says
  so; run `adula:install` to refresh it.

## 1.0.1 — not published separately; included in 1.2.0

Patch release: fixes reported against 1.0.0, with no public API or schema change.
Copied UI files changed; review them with `node ace adula:ui add all --preview`.

* Dates: Arabic Gregorian dates no longer render scrambled in lists and details,
  and due dates in My tasks and the record assignments panel use the calendar
  preference (#19, #33).
* UI: filters and the starter admin pages use the registry Select instead of native
  lists, and the relation filter is searchable (#39). Closing a record dialog returns
  to the list view it was opened from, with its query, scroll and focus, and the row
  actions column stays pinned (#31). Hidden tabs release their realtime stream, so
  more than six tabs work over HTTP/1.1; deploy behind HTTP/2 (#36).
* Theme: `brand.css` can now override the focus ring, destructive color, primary text
  color and font (`--ring`, `--destructive`, `--primary-foreground`, `--brand-font`)
  (#23).
* Generators: module and resource marker lists are written in the layout Prettier
  keeps, so a new module passes lint (#21). `adula:resource` explains that the
  generated migration embeds the definition, and the new `resources.snapshots` doctor
  check reports a pending migration that differs from its resource (#20).
* Workflows: naming errors state the rule and suggest a valid name (#24). An approval
  addressed to a missing role, or to no eligible user, fails at once instead of
  retrying for hours, and the `workflows.roles` doctor check lists role names that
  match no role (#25).
* Starter: `npm test -- <args>` reaches the test runner; the test teardown formats
  `database/schema.ts` (#22). Existing projects can set their `test` script to
  `node ace test` and add the same teardown.
* Starter: `npm run dev` also runs the event worker, restarted by `node --watch` when
  application code changes, so listeners run during development. The new
  `events.outbox` doctor check warns when outbox events wait longer than a minute and
  reports the worker heartbeat (#50). Existing projects can copy `scripts/dev.mjs`
  from a new application and set `"dev": "node scripts/dev.mjs"`.
* Security contract: the generated `resource_contract.ts` follows the resource's
  declared actions. Undeclared create, update and delete routes must return 403, and
  the update fixture is needed only when `update` is declared. The attachment test
  uploads a type the field accepts (#49). Existing projects can copy the helper from
  a new application.
* UI docs: how `className` merges with component variants, and which variant classes
  (hover, dark) stay (#46).

## 1.0.0 — 2026-09-25

The complete approved 1.0 scope, accepted by the owner with release authorization
(ADR 028; scope decisions in ADR 027). Two-factor authentication is not included
and returns in 2.0; impersonation was reviewed by automated tests, with its human
review due in 2.0. Phase 2 was accepted by owner attestation (ADR 025). The k6 budget now passes on a
GitHub runner with the compiled build (list p95 152 ms, save p95 135 ms;
docs/evidence/phase5-performance-2026-09-25.json). Phases 3–6 implemented with consumers and PostgreSQL tests.
All new kit tables arrive through additive migrations (`kit_collaboration`,
`kit_assignments`, `kit_messaging`, `kit_webhooks`, `kit_imports`,
`kit_workflows`).

* Security: impersonation no longer survives sign-out (a shared-browser takeover
  found by an adversarial test), is bound to its target, cannot mint API tokens and
  records the administrator on self-service actions. Reviewed by automated tests
  only; the human review is deferred to 2.0 (ADR 027).
* Collaboration: comments with mentions, followers, tags (with list filtering) and
  per-field change history; notifications only reach users who can read the record.
* Assignments and a "my tasks" page; approval steps reuse assignments.
* Message templates editable per deployment, templated notification e-mail sent by
  the worker, and a realtime notification bell (PostgreSQL NOTIFY on commit, SSE via
  @adonisjs/transmit).
* Outgoing webhooks signed with HMAC-SHA256, retried with backoff, HTTPS-only and
  private-address safe, with a delivery log.
* Personal API tokens (read or read-write) for a bearer-only `/api/v1` resource API
  and a generated OpenAPI 3.1 document.
* CSV import batches with column mapping, processed by the worker with per-row
  errors (XLSX is GAP-006).
* Generic RTL record printing with optional Gotenberg PDF conversion.
* Document lifecycle: amend-by-copy for cancelled documents.
* Workflows: versioned `defineWorkflow` definitions compiled to XState 5, a durable
  engine with row locks, six step types, bounded retries, an approvals inbox, a
  record workflow panel and a failed-runs screen.
* Agent: generated capability catalog (`adula:capabilities`), idea-review reading it,
  and the module, security, schema, UI and performance reviewer skills.
* Release: public API contract report (`pnpm check:api`), a genuine upgrade test from
  a version published on npm (`pnpm test:upgrade --published=<version>`), and a
  Performance workflow measuring the compiled build with k6 on a GitHub runner.

## 0.2.0-alpha.4 — 2026-09-24

* Login: the per-address limit is 100 attempts per minute (configurable with
  `LOGIN_ADDRESS_LIMIT`) so offices behind one address can sign in together;
  per-account lockout is unchanged.
* CI: checkout v7, setup-node v7 (no package cache in release jobs),
  upload-artifact v7, download-artifact v8 (digest mismatches fail),
  pnpm/action-setup v6, all pinned by commit SHA.
* Local k6 budgets still fail (list p95 1140 ms, save p95 1060 ms); this alpha
  accepts no phase.
* Security: e-mail is a case-insensitive identity (additive migration with a unique
  `lower(email)` index); OAuth links only to accounts whose e-mail ownership was proven
  (invitation, mailed recovery or a verified provider); a pending invitation reserves
  its address against self-signup; per-account lockout of failed logins (cleared by
  recovery), a per-address login limit and a password-change limit; nonce-based CSP;
  no-referrer/no-store on recovery pages; OAuth redirects drop the query string; pages
  and activity records carry opaque session handles instead of session ids; passwords
  up to 64 characters; minimal public `/health`.
* Kit: validator-added fields are authorized like submitted ones; saved views may only
  query fields their author may query, list the user's own views first and cap shared
  views; attachment fields accept `accept`/`maxSize` with a default document/image
  allowlist, unbound uploads are capped per user and pruned daily
  (`adula:uploads:prune`); impersonated writes record the administrator and
  administrators cannot impersonate administrators; record history shows display names,
  not e-mails; `adula:gaps report` is registered.
* Performance: only the first list page runs the planner estimate; the database pool
  size is configurable with `DB_POOL_MAX` (default 20).
* Supply chain and hygiene: GitHub Actions pinned by commit SHA with Dependabot, npm
  pinned in the publish job, generated `.env.example` without local hosts, users or
  addresses; removed unused dependencies (zod, @hookform/resolvers, @casl/react,
  @casl/ability in the reference app, @ucast/sql), the obsolete probe and PowerShell
  wrapper; reconciled stale publication statements in the docs.

## 0.2.0-alpha.3 — 2026-09-23

* Prefer successful direct `docker version` and `docker compose version` probes;
  use default-distribution WSL Docker only after direct Docker fails on Windows.
* Pin the chosen backend through installation and generated development, tests,
  Ace, service start and service stop commands; never switch daemons on failure.
* Keep WSL alive only on its fallback path, including migrations and tests.
  Direct Docker never starts a WSL session.
* Preserve matching kit/UI/creator versions on alpha without claiming stable acceptance.

## 0.2.0-alpha.2 — 2026-09-23

* Validate the supplied project directory before collecting company details.
* Check Docker Compose and engine availability before prompts or project writes,
  with Windows/WSL guidance and the existing PostgreSQL/Redis alternative.
* Reuse Docker in the default WSL distribution from Windows automatically; ask
  before installing missing Docker Desktop with winget in interactive setup.
  Declining offers existing services or cancellation; unattended mode never installs.
* Clarify that company display names may retain uppercase letters and that
  preflight failures do not necessarily leave files or databases behind.
* Keep matching kit/UI/creator versions on alpha; no stable acceptance is claimed.

## 0.2.0-alpha.1 — release candidate preparation, 2026-09-22

* Prepare the owner-authorized experimental alpha distribution and one-command
  creator; keep next/latest and incomplete 1.0 acceptance explicitly blocked.
* Select local production-mode Docker staging and framework-only delivery (ADR 024).
* Correct the source/provenance destination to adulash/adula-kit.
* Include managed diagnostic files in the production image so initial installation
  and doctor can verify the same UI and agent assets as the source checkout.
* Use PostgreSQL 17 backup/restore clients in CI; the first remote run exposed the
  runner's incompatible default PostgreSQL 16 client.

## 0.2.0 — unreleased

* Add @adula/create-app for one-command creation from an empty folder: AdonisJS, application screens, kit/UI, managed design skill, company identity, isolated PostgreSQL/Redis, fresh migrations, administrator setup and verified assets. Keep registry availability pending publication and host/external-service prerequisites explicit.

* Keep the complete 1.0 acceptance scope; prepare evidence-gated manual npm publication with provenance and the exact independently tested archives.
* Consolidate installation/development/release documentation, align package metadata and licenses, and record the reserved @adula scope.
* Remove educational customers/orders/tasks modules from normal application operation; retain their migrations, listeners and page overrides only as isolated test fixtures, without dropping existing data.

* Ship a business-focused frontend-design skill and route UI work to it through managed agent rules. Request company identity at kickoff and preserve project-owned branding notes across installation.
* Use shadcn components as the agent default, with Dialog for all forms and record details unless the user requests another presentation.
* Add the copied ResourceSurface, use it for generic resource forms/details and the reference order form, and use shadcn Select for lookup and organizational fields. Preserve the explicit page option.
* Verify both managed skills in doctor and test skill repair, identity preservation and modal interaction.

### Foundation carried into 0.2.0

* Establish the pnpm workspace on the official AdonisJS 7 starters.
* Add the resource registry, CASL authorization with PostgreSQL parity tests, organizational scope and field contracts.
* Add transactional JSON resource CRUD, version conflicts, sequences, soft deletion and outbox/listener deduplication.
* Add the reference modules, generator, core bootstrap and diagnostic commands.
* Add local PostgreSQL helpers, CI and unverified deployment/backup assets.
* Wire Redis-backed actor caching, adonis-jobs event delivery, a single scheduler, heartbeat checks and backup failure notifications. Verify actual queue redelivery against PostgreSQL and Redis on Node 24.
* Add independent-consumer configuration, migration discovery, copied HTTP contract harness, repeatable installation and managed agent hashes.
* Add reference module scaffolding/removal with archival and dependency checks.
* Add authorized selected-column projection, estimated counts, packed field rules and editor metadata.
* Add the 25-component Arabic/RTL UI registry, customization protection and update previews; build a hand-designed Arabic order list and form.
* Reconcile inline inserts, updates and explicit soft deletes in one transaction, protect submitted parents and add versioning to reference order lines through an additive migration.
* Verify real browser create/edit/search/mobile behavior and both packed packages in an independent application.
* Add schema-aware money/date/timestamp authorization, Unicode text ordering, calendar-preserving DATE conversion and normalized scalar/JSON write contracts.
* Add the optional MCP resource adapter with authenticated HTTP, CSRF, field/scope and mutation tests.
* Persist submission envelopes atomically with their corresponding outbox events and check migration inventory in doctor.
* Restrict Tailwind source discovery to consumer-owned frontend files, fixing excessive memory use in an independent nested consumer build.
* Generate explicit HTTP fixtures that verify real record isolation, mapped storage, normalized fields, uniqueness, conflicts and soft deletion; guard kit tests with PostgreSQL 17 and a dedicated test database.
* Exercise all field kinds in a PostgreSQL service fixture and reject sparse JSON arrays before storage can change their meaning.
* Diagnose local upload volume and conservatively identify project pages to review after copied UI changes.
* Make packed-consumer installation verification portable through Node with an immutable official starter revision and isolated database environment.
* Accept the official Drive and limiter adapters under a recorded freshness exception, and configure Drive, attachments, limiter, Ally and SMTP mail on private disks and optional credentials.
* Store attachments in a kit table with disk-relative paths, enforce uploader and organizational ownership inside the write transaction, and serve downloads only through the record's own view policy.
* Move files between disks with `adula:storage:migrate`, resumable and non-destructive, and prove a restored record still opens its attachment with `backup:restore-test` on a monthly schedule.
* Complete the authentication lifecycle: password recovery by mail, revocable tracked sessions, disabled accounts, optional Ally providers, rate limits and auth activity.
* Add the fixed core administration screens — users, the roles and rules matrix with a validated condition editor, the movable organizational tree, activity, jobs and health, settings, notifications, sessions — with impersonation visible in every layout.
* Add a route scan that refuses anonymous and unauthorized clients across every registered route.
* Complete the generated interface: every field control, belongsTo autocomplete, inline rows, URL-driven sort, filters and search, virtualization above 200 rows, CSV export, deferred activity and children, and the page override rule.
* Report the field's accessible name without its required marker, and submit the whole form on update so resource validators see a complete document.
* Add `adula:gaps report` and a k6 workload script carrying the plan's performance budget.

See the implementation status and gaps for incomplete plan requirements. This is not a 1.0 release.
