# Applications in a system

A company runs one AdulaJS deployment: the **system** (النظام). Each business area inside it,
such as assets, maintenance or HR, is an **application** (تطبيق). An application is a module
under `app/modules/<name>`, registered in `start/modules.ts`. Do not run a separate deployment
per business area: applications in one system share data and people.

## What an application shares

Every application in a system uses the same:

- **Users and sign-in.** One account per person, one login, one session for the whole system.
- **Roles.** An application ships default roles; administrators assign them on the same roles
  screen as every other role, and a person can hold roles from several applications.
- **Organisation tree.** Scoped resources belong to an organisation unit, so departments and
  branches limit what each person sees across all applications.
- **Notifications and the task inbox.** Assignments, workflow approvals and mentions from every
  application arrive in one inbox ("my tasks") and one notification list.
- **Lookups and sequences.** Values of a lookup group, and numbering sequences, are managed on
  the administration screens `/admin/lookups` and `/admin/sequences`.
- **Audit.** Every change lands in the same activity log.

### Organization unit types

The system's organization application declares the unit types once (ADR 057 §1); no other
application keeps a type, a kind or a second hierarchy of its own:

```ts
export default {
  name: 'organization',
  label: { ar: 'الهيكل التنظيمي' },
  dependsOn: [],
  resources: [],
  orgUnitTypes: [
    { key: 'region', label: { ar: 'منطقة' }, parents: [null] },
    { key: 'facility', label: { ar: 'منشأة' }, parents: ['region'] },
    { key: 'clinic', label: { ar: 'عيادة' }, parents: ['facility'] },
  ],
} satisfies Module
```

- `key` (`/^[a-z][a-z0-9_]{0,39}$/`) is what `org_units.type` stores; `label` needs Arabic.
- `parents` lists the types a unit may sit under, `null` for a root. Omitted, the type may
  sit anywhere, so a system can declare types before it declares parents.
- Only one module may declare `orgUnitTypes`; the registry refuses a second one, duplicate
  or malformed keys and unknown parents at boot. An application that needs a new type asks
  the domain architect, who adds it there.
- Creating a unit refuses an undeclared type (`422 E_ORG_TYPE`) and a parent the type does
  not allow (`422 E_ORG_TYPE_PARENT`); a move checks the new parent the same way. The
  structure screen offers the allowed types as a list.
- `OrgUnitsAdmin.retype(actorId, id, type)` (the screen's «تغيير النوع») changes a type when
  the parent allows the new one and the new one allows every child; otherwise
  `409 E_ORG_TYPE_CONFLICT` names what blocks it. It logs `retype` with `{ from, to }`.
- A system that declares no types keeps free text, unchanged. Once types are declared,
  existing units of an undeclared type keep working; `adula:doctor` fails `org.types` for
  them and `org.type_parents` for units under a parent their type does not allow, and the
  administrator fixes each with «تغيير النوع» or a move. Nothing is rewritten automatically.

### Unit codes

A unit may carry a short code (ADR 057 §3), stored in `org_units.code`: trimmed, 1–32
characters without spaces, compared without letter case; empty means none, and units without
a code never collide. Integrations and imports identify a unit by it.

- The organization module declares where a code is unique: `orgUnitCode: { unique: 'system' }`
  (one code names one unit in the whole system, the default) or `{ unique: 'type' }` (a network
  and a sector may both be `KHN`).
- `OrgUnitsAdmin.setCode(actorId, id, code | null)` (the screen's «رمز الوحدة») sets or clears
  it and logs `code` with `{ from, to }`; `create` accepts an optional `code`. A code another
  unit holds in the scope is `409 E_ORG_CODE_TAKEN`; a malformed one is `422 E_ORG_CODE`.
  Rename, move and delete never touch it, and a retype that would make two units of one type
  share a code is refused.
- A unique index enforces the scope. The kit migration creates it for `'system'`; after
  declaring `'type'` (or switching back), run `node ace adula:resource:migration org_units`,
  which writes a project migration that replaces the index and refuses to run while units
  share a code in the new scope, naming them. `adula:doctor` fails `org.code_scope` while the
  index and the declaration differ or such duplicates exist.
- Pickers of organization units show the code after the name, so a search finds either.

### Unit profiles

An application keeps its own facts about a unit in a unit profile (ADR 057 §2), never in a
column it adds to `org_units`:

```ts
export const facilityProfiles = defineResource({
  name: 'facility_profiles',
  label: { ar: 'ملف المنشأة' },
  scoped: true,
  orgUnitProfile: { types: ['facility'] },
  fields: { beds: { type: 'integer', label: { ar: 'عدد الأسرّة' } } },
  // list, form, show, actions as for any resource
})
```

- `orgUnitProfile` needs `scoped: true` and no `scope.from`. Its records belong to one unit
  each: a second live profile for a unit is `409 E_DUPLICATE`, and an update that changes the
  unit is `422 E_PROFILE_UNIT_FIXED`. `types` (optional) lists declared unit types; create
  refuses a unit of another type (`422 E_PROFILE_TYPE`) and the form offers only those units.
- A profile stores no structural fact. The field keys `name`, `type`, `kind`, `code`,
  `parent`, `parentId` and `path` are refused at boot (`E_PROFILE_STRUCTURAL_FIELD`), and so
  is a relation to another profile. Use another key for another concept (`tradeName`).
- The create-migration creates the partial unique index on `org_unit_id` over live rows; for
  an existing table, `node ace adula:resource:migration <resource>` adds it.
- Reads name the unit with its code and type. `ResourceService.orgUnitProfiles(unitId,
  actor)` returns each profile resource the actor may view whose `types` admit the unit, its
  profile when the actor may view it, and whether the actor may create a missing one. The
  reference unit page (`/admin/org-units/:id`) shows one tab per entry and creates or edits
  the profile in a dialog.
- A unit with a profile, live or in the recycle bin, is not deleted, and a retype to a type the
  profile does not admit is refused; neither touches the profile. `adula:doctor` fails
  `org.profiles` for a profile of a unit outside its types or two live profiles of one unit.

### Person profiles

An application keeps its own data about a person (job title, license, specialty) in a person
profile (ADR 058 §7), never in a people table of its own and never by copying the person's
name, e-mail or sign-in:

```ts
export const staffProfiles = defineResource({
  name: 'staff_profiles',
  label: { ar: 'الملف الوظيفي' },
  scoped: false,
  personProfile: true,
  fields: { licenseNo: { type: 'string', label: { ar: 'رقم الترخيص' } } },
  // list, form, show, actions as for any resource
})
```

- `personProfile: true` adds a required `person` field (`user` type), first in list, form and
  show; a definition may declare it itself as a required user field. A second live profile
  for a person is `409 E_DUPLICATE`, and an update that changes the person is
  `422 E_PROFILE_PERSON_FIXED`; the form shows the person but does not let it change.
- The field keys `name`, `fullName`, `email`, `password`, `phone` and `disabledAt` are
  refused at boot, case-insensitively (`E_PROFILE_IDENTITY_FIELD`): read them from the person.
  Another concept takes another key (`workEmail`). A resource is a unit profile or a person
  profile, not both.
- The create-migration creates the partial unique index on the person column over live
  rows; for an existing table, `node ace adula:resource:migration <resource>` adds it.
- `ResourceService.personProfiles(personId, actor)` returns each profile resource the actor
  may view, its profile when the actor may view it, and whether the actor may create a missing
  one; 404 when the person does not exist. The reference person page (`/admin/users/:id`)
  shows one tab per entry and creates or edits the profile in a dialog, as the unit page does.
  Systems created earlier copy `inertia/components/profile-tabs.tsx`, `app/services/profiles.ts`
  and the person page's `profiles` prop.

### Who changes the structure

A unit is added, renamed, coded, retyped, moved or deleted only by someone who holds that
permission at the unit above its parent (the grandparent) or higher (ADR 057 §5). Nobody in
the parent itself, a sibling or a child unit has it, and units at the root level or directly
under a root are changed by the system administrator alone.

- The permission is a role rule on the subject `core.org_units` («الهيكل التنظيمي» in the
  roles matrix), one action per operation: `create`, `rename`, `code`, `retype`, `move`,
  `delete`, or `manage` for all. Assign the role at the unit whose grandchildren it governs
  (a regional manager's role at the region adds kitchens under the region's restaurants), or
  deployment-wide to act wherever a grandparent exists. `create all` and other rules on `all`
  never grant it; only `manage all` (the system administrator) does.
- Every `OrgUnitsAdmin` write takes the tree lock and reads the actor's roles fresh: the
  position is the unit's parent (the new parent for `create`), and a move needs the rule at
  both the old and the new parent. Disabled persons and persons without sign-in never qualify.
  Refusal is `403 E_ORG_STRUCTURE`.
- A move never widens what the mover sees (owner's decision 1b): a unit outside the mover's
  memberships, or whose subtree lies only partly inside them, may not land inside them, since
  its records would open to the mover (`403 E_ORG_STRUCTURE`, read fresh under the tree lock).
  Moves that keep or narrow the mover's scope are allowed; the activity log records each move.
  The structure screen marks each unit `inScope` and never offers such a target.
- Only the administrator learns that a unit id does not exist (`404 E_ORG_NOT_FOUND`); anyone
  else gets `403 E_ORG_STRUCTURE`, so a narrow grant cannot probe the tree.
- `OrgUnitsAdmin.structure(actorId, scope)` returns the units in the actor's scope and in the
  subtrees where they may act, each with `actions` (on the unit) and `childActions` (`create`
  or `move` under it), plus `rootActions`; `null` when they hold no structural action.
  `rights(actorId)` returns the `StructureRights` behind it.
- The reference structure screen `/admin/org-units` sits outside the administrator-only group:
  anyone holding a structural action opens it from the sidebar («الهيكل التنظيمي») and sees
  only the actions the rule allows. When the system requires a second factor for
  administrators, it also requires it of anyone holding a structural action deployment-wide
  (owner's decision 2b; `StructureRights.deploymentWide()`); a grant at a unit is not asked.
  Systems created earlier copy the route group, the `structure` middleware, the controller,
  the page, the sidebar link in `layouts/workspace.tsx` and the `canManageStructure` shared prop.
- Out of the box only the system administrator holds the permission, so nothing changes until
  the domain model names the roles. `adula:doctor` warns `org.structure_roles` for a role whose
  structural actions can never apply where it is assigned (no children under its units for
  `create`, no grandchildren for the others).

## Decide before adding: the domain model

Applications in one system integrate; they never duplicate each other. Before a new
application, resource or page, the agent follows the managed `domain-architect` skill
(`.agents/skills/adula-domain-architect/SKILL.md`) and climbs the decision ladder, stopping at
the first rung that suffices:

1. Show data that already exists in a new place, without storing it.
2. A field in an existing resource, in the same application or in an older application that
   owns the concept.
3. A tab or page in an existing application, even another one.
4. A new resource in an existing application.
5. A new application.

The agent writes why each earlier rung is not enough. The architect may extend an existing
application instead of building a requested new one. The result goes to the project-owned
`docs/domain-model.md` (created empty by create-adulajs; the template ships in
`adula/build/agent/domain-model.template.md`): each shared concept with its one owner
application and resource, its readers, every resource with its record features and rung, what
each application offers the others, and the planned pages and applications, which never appear
as disabled «قريبًا» titles. The owner approves the model before the first application and at
every change of a concept's owner, and the model records an owner decision only with the
owner's quoted words and date. The `domain-review` skill reviews a change against the model.

`node ace adula:doctor` reports the `domain.model` check: it fails when a registered resource
is missing from the Resources table, or when a concept of the Concepts table does not name
exactly one owner resource in backticks (none, or several in one row or in several rows), or
when the file has no Concepts or Resources table. A system without `docs/domain-model.md`,
such as one upgraded from an earlier release, gets a warning instead, until its architect
writes the model from the template. This warning for an absent file is a proposal, awaiting
the owner's approval, that keeps a minor upgrade from failing `adula:doctor`.

## What an application offers the others

Each application may declare its public surface in `app/modules/<app>/public.ts`: the values
and checks other applications may use, such as «رئيس هذا الشخص». Another application imports
that file only, never the application's models, services, resources or tables, and lists the
application in its `dependsOn` (ADR 061). Each export states whether it reads as a user (it
takes the actor and reads through `ResourceService`) or as the system (for a listener after its
own checks). `adula:app` creates an empty `public.ts`, and `adula:capabilities` lists what each
application exports.

Two checks keep the boundary:

- The ESLint rule `adula/no-cross-module-import` refuses an import of another application
  unless it resolves to its `public.ts`. New systems enable it; an existing system adds
  `'adula/no-cross-module-import': 'error'` to its `eslint.config.js` when it is ready.
- `node ace adula:doctor` warns (`modules.boundaries`) about a raw query on another
  application's table, with file and line, and about an import of an application that
  `dependsOn` does not declare.

## Add an application

```bash
node ace adula:app leave_requests --label-ar="طلبات الإجازة" --label-en="Leave requests"
```

| Option | Meaning |
| --- | --- |
| `<name>` | Slug: lowercase letters, digits and `_`, starting with a letter, at most 40 characters. Reserved framework names (`admin`, `users`, `roles`, `lookups` …) and existing applications are refused. |
| `--label-ar` | Required Arabic label; it names the application's menu group. |
| `--label-en` | Optional English label; defaults to the title-cased name. |
| `--dry-run` | Prints every folder and file it would create and the `start/modules.ts` change; writes nothing. |

The command creates:

- `app/modules/<name>/module.ts`: the labels, `dependsOn: []`, the example resource and two
  default roles, `<name>_manager` (view, create, update, delete) and `<name>_user` (view,
  create, and update only the records the user created).
- One example resource named after the application, generated like `adula:resource`:
  definition, create-migration and its security contract test. Validation, columns and
  forms derive from the definition; no validator, model or factory is written.
- The empty module folders (`models`, `resources`, `validators`, `migrations`, `workflows` …).
- A smoke test, `tests/functional/<name>/smoke.spec.ts`, that opens the resource list as an
  administrator and checks the application's menu group.
- The registration in `start/modules.ts` behind the `/* adula:modules */` marker.

Then:

1. `node ace migration:run`.
2. Fill the example resource (fields, list, form; see [resource definitions](resources.md)),
   then `node ace adula:resource:migration <name>` and `node ace migration:run` again to add
   the new columns. Update the contract fixture in `tests/functional/<name>.spec.ts`.
3. `node ace adula:install` creates the default roles and lookup values that are missing. It
   never changes a role or lookup row that already exists, so administrators own them after
   installation.
4. Assign the roles to people on `/admin/users`, then run the tests.

Add further resources with `node ace adula:resource <resource> --module=<name>`.

## Pages and the menu

Each application is one entry in the sidebar, under «التطبيقات». The entry opens the
application's first tab; its other pages are a row of tabs under the header, the pattern of
the administration sections (ADR 049). The tabs are the application's designed pages, then
the lists of its resources, in the order the module declares them. An application without a
tab the user may open is not shown, so every entry opens a page that works: there are no
disabled or "coming soon" entries. Pages that are planned but not built stay out of the code.

A designed page is a route the system serves itself, declared in `pages`:

```ts
export default {
  name: 'suppliers',
  label: { ar: 'الموردون', en: 'Suppliers' },
  dependsOn: [],
  resources: [supplyCategories, suppliers, supplierEvaluations],
  pages: [
    {
      key: 'reviews',
      label: { ar: 'مواعيد المراجعة', en: 'Review schedule' },
      route: '/suppliers/reviews',
      resource: 'supplier_evaluations', // with `action` (default 'view'): who sees the tab
      icon: 'calendar-clock', // a key of inertia/components/page_icons.ts
    },
  ],
} satisfies Module
```

- `route` is `/<module>` or a plain address beneath it, without parameters. Addresses beneath
  it (`/suppliers/reviews/7`) belong to the same tab. Register the route in `start/routes.ts`
  behind `middleware.auth()`, and read the records through `ResourceService` so the page shows
  only what the viewer may see; the tab is presentation, the route's authorization decides.
- `resource` belongs to the application or to one it depends on, and offers `action`.
- A module named like a framework address (`resources`, `admin`, `dashboards`, `account` …)
  cannot have pages: the registry refuses them, since its routes would collide.
- A resource that a designed page shows declares `nav: false`: its list leaves the menu and
  the tabs, while its routes, API and permissions stay as they were.
- `icon` names a key of the project-owned `inertia/components/page_icons.ts`; add keys there.
- `tabs` (optional) orders the tabs by page key and resource name, so pages and lists may
  interleave: `tabs: ['reviews', 'suppliers']` puts the suppliers list right after the page.
  Tabs it does not name follow in the default order. A page key may not also name one of the
  module's resources.

### Shortcuts to other applications

When users of one application often need another, the application declares a shortcut with
`links`. It shows at the end of the application's tab row, apart from the tabs, since it opens
another application:

```ts
export default {
  name: 'suppliers',
  // ...
  links: [
    { module: 'orders' }, // the orders application's first tab, labelled «الطلبات»
    { module: 'orders', tab: 'order_lines', label: { ar: 'بنود الطلبات' } },
  ],
} satisfies Module
```

- `module` is another application of the system; it need not be a dependency.
- `tab` (optional) is a page key or resource name of that application; without it the link
  opens the application's first tab for the user. `label` defaults to the tab's or the
  application's label.
- A link shows only to a user who may open its target, so it never leads to a refused page;
  the target's own routes still decide access.
- The registry refuses an unknown application or tab, a link to the application itself and a
  link declared twice.

Shortcuts from a record to a related record of another application come with record pages.

`node ace adula:doctor` checks the declarations against the routes the system serves:
`navigation.pages` fails on a declared page that no GET route serves (its tab would open
nothing) and, in an application that declares pages, on a GET route under `/<module>` that is
neither a declared page nor beneath one (no tab would reach it). In an application that
declares no pages yet (a system from before pages existed) such a route is a warning that
advises declaring it in `pages`. It also warns on a page that only a route with parameters
(`/<module>/:id`) serves; `navigation.hidden` warns on a `nav: false` resource that no page
shows, since the menu would lead to none of its records.

`ResourceService.applications(actor)` returns this structure, with each application's `links`
resolved for the actor, and the shell receives it as the `applications` page prop.
`navigation(actor)` keeps its earlier shape (one link per listed
resource) for existing code.

## Integrate with the company's other software

A system talks to the outside through shared, audited channels, never through direct database
access:

- **API.** `/api/v1` exposes the resource operations with the token owner's current
  permissions; administrators create API tokens under «الإعدادات ← رموز API» and
  `/api/v1/openapi.json` describes what the caller may use. See
  [API tokens and OpenAPI](business-features.md#api-tokens-and-openapi).
- **Outgoing webhooks.** Signed deliveries of domain events to subscribed HTTPS endpoints. See
  [Outgoing webhooks](business-features.md#outgoing-webhooks).
- **Inbound webhooks.** Signed events from other software, raised as `inbound.<key>.<event>`
  and handled by an application's idempotent listeners. See [Inbound webhooks](business-features.md#inbound-webhooks).
- **Imports.** CSV imports into any resource, validated like the form. See
  [CSV import](business-features.md#csv-import).

## End-to-end example: leave requests

The test fixture `apps/reference/tests/fixtures/modules/leave_requests` was scaffolded with the
command above and then filled in. Following ADR 017 it is a test fixture only: it is registered
through `tests/fixtures/modules.ts`, never in the reference system's normal menu.

What was added after scaffolding:

- The resource fields: employee (a user), start and end dates, reason, and a status lookup.
- A lookup group declared by the module, seeded by `adula:install`:

  ```ts
  lookups: {
    leave_request_status: [
      { key: 'pending', label: { ar: 'قيد المراجعة', en: 'Pending' } },
      { key: 'approved', label: { ar: 'معتمد', en: 'Approved' } },
      { key: 'rejected', label: { ar: 'مرفوض', en: 'Rejected' } },
    ],
  },
  ```

`apps/reference/tests/functional/leave_requests_app.spec.ts` checks the result end to end on
PostgreSQL:

- After seeding, an administrator sees `leave_requests_manager` and `leave_requests_user` with
  their rules on the roles screen, and seeding again changes nothing.
- The administrator's menu has the «طلبات الإجازة» group.
- A holder of `leave_requests_user` lists and creates requests and edits their own, but cannot
  edit another person's request or delete one; the manager can.

The command itself is covered by `packages/adula/tests/app_command.spec.ts`, which runs
`node ace adula:app` in a temporary copy of the reference system and typechecks the result.
