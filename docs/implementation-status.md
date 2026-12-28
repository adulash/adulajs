# Implementation status

Current state of AdulaJS 2.3.0 on 2026-11-14. [CHANGELOG.md](../CHANGELOG.md) is the
chronology of what changed and when; [GAPS.md](../GAPS.md) lists what users still cannot
do. This page describes what exists today.

## Model

One deployment per company is a **system** (نظام). Each business module inside it
(sales, HR and so on) is an **application** (تطبيق), registered as an AdulaJS module.
Arabic is the base language of the interface; other languages are optional and
chosen per user (docs/languages.md, ADR 041).

## Packages

| Package | npm name | Contents |
|---|---|---|
| `packages/adula` | `adula` | Resource framework, services, migrations, Ace commands, ESLint rules, agent skills |
| `packages/ui` | `@adula/ui` | Copy-in shadcn/ui registry of 42 components, theme and fonts |
| `packages/create-adulajs` | `create-adulajs` | Creator (`npm create adulajs my-system`) and 1.x upgrade |

All three share one version and are published together from a `v<version>` tag
(see [releasing](releasing.md) and the [release table](releases.md)).

## Core capabilities (`adula`)

* Resources: `defineResource` with 21 field types (string, text, email, phone, url,
  integer, money, decimal, percent, boolean, date, datetime, json, enum, multiSelect,
  attachment, belongsTo, user, hasMany, manyToMany, lookup), length/pattern/format and
  numeric range constraints, declared defaults, `visibleWhen`, composite `unique`, record
  titles, sequences, optimistic versions (409 on stale writes), soft delete,
  draft/submit/cancel and amend-by-copy, create defaults from the URL, keyset pagination
  with a 100-row cap. See [resource definitions](resources.md).
* The definition is the source of truth (ADR 045, Unreleased): writes are validated by a
  VineJS validator derived from the fields unless the resource declares its own
  (`definitionValidator`, extensible through `definitionSchema`), every stored value is
  checked against its field again, `model` is optional, and `resourceSchema` drives both
  `createResourceTable` and the `resources.schema` doctor check.
* Authorization: CASL rules with SQL/in-memory parity, organizational scope as a separate
  AND condition, field-level redaction and writable whitelists, `$actor.id` conditions,
  conditions across one belongsTo level (ADR 059, EXISTS in SQL, `loadRelated` in CASL),
  inherited scope from the narrowest of several optional parents with a root fallback
  (`scope: { from, or?, fallback: 'root' }`, `rehome` per parent, ADR 029), `systemSave()`
  for module code. The roles screen, `adula:doctor` and `adula:install` share one check for
  roles that may write a scope-inheriting child without `view` on a parent (#149).
* Saved views (ADR 065): a shared view may name an audience of roles and units, publishing
  takes the `share` action («مشاركة العروض»), and `describe()` returns `canShareViews`.
* `ResourceService`: list (equality, `in`, range and empty filters, full-text search, tags, sort, deleted records), show, save,
  delete, restore, CSV export of the filtered set, `aggregate()` (group, count, sum), titles, editor options, inline child rows,
  related records of other resources in the record dialog (`related`, ADR 060), related
  columns from a linked record (`'employee.jobTitle'`, ADR 062).
* Lists (ADR 046): bulk actions with per-row authorization (`BulkActions`,
  `defineBulkActions`), a «المحذوفات» view with restore, and dashboards built on
  `aggregate()` (`defineDashboard`, `Dashboards`).
* Administration services: users, invitations, roles and rules, organizational units,
  settings, sessions, impersonation with audit, activity log, runtime health, setup center.
* Collaboration: comments with mentions, followers, tags, field history, assignments and
  one "My tasks" page for tasks and approvals.
* Record features (ADR 063): `features` on a resource lists the comments, follow, tags,
  assignments, history, activity, print, saved views, import and export it offers; the
  interface shows only those and the services refuse the rest (404 `E_FEATURE_DISABLED`).
* Per-user interface preferences (ADR 049): `definePreference`/`UserPreferences` on the
  settings table, `PUT`/`DELETE /account/preferences/:key`, shared `preferences` prop.
* Notifications: message templates editable by administrators, in-app inbox with realtime
  SSE (one shared stream per browser), e-mail delivery by the worker, per-user channel
  preferences and a signed HTTP provider channel for SMS or WhatsApp.
* Integrations: signed outgoing webhooks with retries, signed inbound webhooks with
  deduplication, API tokens with `/api/v1`, per-caller OpenAPI and a generated typed
  TypeScript client (`/api/v1/client.ts`, `adula:client`), imports through the worker with
  format adapters (CSV and guarded xlsx built in), CSV and Excel templates, dry run and upsert, scheduled sync jobs with
  run history, RTL print page with optional Gotenberg PDF, optional MCP tools (`adula/mcp`).
* Workflows: versioned workflows with condition, update, notify, approval, decision,
  delay, http and end steps; row locks, bounded retries, failed-runs screen;
  transitions resolved from the step table (ADR 044, XState kept only for the
  deprecated `machine` until the next major); approval delegation while out of office
  (`/account/delegations`, `/admin/delegations`) with audit of who acted on whose
  behalf; per-step SLA deadlines with reminders and escalation (overdue, notify or
  reassign, including the approver's manager in the org tree) by the `sla:evaluate`
  job.
* Attachments: private storage on Drive disks (filesystem or S3), authorized download,
  upload grants, `adula:storage:migrate`, upload pruning.
* Built-in assistant (ADR 052): `Assistant`, `AssistantSettings` and `createChatClient`
  over an OpenRouter key sealed in `ai.assistant`; reads through the shared resource tool
  runner as the signed-in user, proposes writes that run only after the user confirms,
  per-user rate and daily token limits, `core.ai` audit entries, `adula:assistant:prune`.
* Appearance and occasions (ADR 053): `Appearance` with the base identity in
  `appearance.identity`, WCAG AA colour checks for both themes, PNG/JPEG/WebP logos stored as
  attachments, dated occasions without overlaps resolved per request in the system time zone,
  the `appearance` shared prop and «المظهر والهوية». The guest and workspace shells show the
  name, logo and banner after their 2.3.0 branches merge.
* Encrypted backups (ADR 051): download by an administrator, Google Drive and OneDrive
  uploads (manual or scheduled), `backup:seal` and `backup:open`. Real Drive and OneDrive
  delivery is unverified until the owner's OAuth clients complete a connection; tests use
  local fakes of both APIs.
* Operations: outbox and jobs, scheduler/worker heartbeats, `backup:create`,
  `backup:verify`, `backup:restore-files`, `backup:restore-test`,
  `adula:restore:reconcile` (see [operations](operations.md)).
* Commands: `adula:install`, `adula:doctor`, `adula:resource`, `adula:app`, `adula:client`,
  `adula:module:add`, `sla:evaluate`,
* Commands: `adula:install`, `adula:doctor`, `adula:resource`, `adula:resource:migration`
  (additive migration of what a table lacks), `adula:resource:snapshot` (deprecated),
  `adula:app`, `adula:module:add`,
  `adula:module:remove`, `adula:ui`, `adula:capabilities`, `adula:gaps`, `adula:upgrade`.
* Agent support: managed AGENTS.md block, business-design and review skills, generated
  capability catalog, ESLint rules `adula/no-core-patching` and
  `adula/no-system-save-in-controllers`. The public API contract is `api/adula-api.json`.

## Reference application (`apps/reference`)

The AdonisJS 7 + Inertia/React host whose application code the creator copies into new
systems: authentication (password recovery, sessions, optional Google/GitHub sign-in),
administration screens, a workspace with module groups (sidebar expanded, icons or hidden, or
a top layout; per-user order; light, dark or device theme; «مهامي» beside the bell;
administration sections with sub-tabs, ADR 049) and generic resource pages with record
dialogs. Its production Dockerfile, Compose files, Caddy and deploy scripts stay in
`apps/reference` ([operations](operations.md)). The educational customers/orders/tasks
modules exist only as test fixtures under `apps/reference/tests/fixtures` (ADR 017).

## Consumers under `tests/`

* `tests/release`: Node tests for packaging, the public API contract, the upgrade
  harness, the performance harness and issue templates (`pnpm test:release`).
* `tests/consumer`: an independent application built from packed archives
  (`pnpm test:consumer`).
* `tests/medical-consumer`: a disposable customized consumer with seed data, k6 load
  and restore checks (`pnpm test:medical`).
* `pnpm test:create` builds a system from the packed creator; `pnpm test:upgrade
  --published=<version>` upgrades a published version in place.

## Test counts

Counted on 2026-10-18 as `test(`/`it(` declarations at the start of a line, per suite.
Japa and `node:test` run more cases than declarations where a helper registers tests
(each `resourceContract()` call registers 7).

| Suite | Files | Declarations |
|---|---|---|
| Core (`packages/adula/tests`, PostgreSQL 17) | 34 | 212 |
| Reference HTTP (`apps/reference/tests/functional`) | 27 | 124 |
| Reference browser (`apps/reference/tests/browser`, Playwright) | 10 | 35 |
| Reference helpers and opt-in S3 acceptance | 2 | 8 |
| UI (`packages/ui/tests`) | 2 | 7 |
| Creator (`packages/create-adulajs/tests`) | 10 | 52 |
| Release (`tests/release`) | 6 | 16 |
| Medical consumer (`tests/medical-consumer`) | 1 | 3 |

## Known limits

* `adula:resource:migration` adds columns, join tables and unique indexes only; type
  changes and search-vector changes need a hand-written migration.
* CSV import does not map multiSelect or manyToMany fields.
* Excel import reads the first sheet only and does not evaluate formulas; SAML SSO is
  not available. Two-factor authentication (TOTP) and
  OAuth/OIDC SSO are described in [authentication.md](authentication.md); the typed
  TypeScript API client in [integration.md](integration.md).
* Exports (CSV or Excel) are capped at 5000 rows; restore follows the delete permission
  (ADR 046).
* Arabic is the base language; English is optional for the framework's own strings
  ([languages.md](languages.md)).

The full list is in [GAPS.md](../GAPS.md).
