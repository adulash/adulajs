# ADR 057 — One shared organization structure: unit types, unit profiles, unit code

Date: 2026-12-08. Status: accepted by the owner on 2026-12-09 («أعتمدها كلها», covering every
architect decision listed in PR #219). Issue #218. Amends ADR 001 (resource framework: a new field type and a new
resource kind) and the core administration of ADR 014 (who may change the tree).
Companion: ADR 058 (the person in core).

## Context

The owner asked that systems built on AdulaJS be integrated applications over one
organization, not isolated islands (plan "تطبيقات متكاملة وليست جزرًا", 2026-12-08,
Phase 5). A trial system on 2.4.0 showed what happens without a shared structure: one
application kept its own `kind` column and a second hierarchy beside `org_units`, with no
synchronization, and fifteen `belongsTo` fields in eight resources pointed at that
application's table instead of at the unit, so a profile became the unit's identity.
The cause was not where properties live; it was that an application table repeated the
structure's own facts: type, name and parent.

What AdulaJS has today (measured on `main` at fe373c37):

* `org_units` (core, `src/database/schema.ts:9`) holds `id`, `parent_id`, `name`, a free
  text `type` and the `ltree` `path`. It is not a resource: no field permissions, no field
  activity, no `resources.schema` check, no soft delete.
* `OrgUnitsAdmin` (`src/core/org_units.ts`) creates, renames, moves and deletes. Type is
  set at creation and can never change. The HTTP routes sit in the administration group,
  so only a user who `manage`s `all` may change the tree.
* Every write on `org_units` bumps `authorization_revision` through the
  `adula_invalidate_auth` trigger (`schema.ts:59-62`), so every cached actor reloads.
* A scoped record's `org_unit_id` is the only reference to a unit; reading a record adds
  the unit's name (`src/admin/resource/read.ts:308`) and scope follows `org_units.path`
  (`src/admin/resource/shared.ts:117`), so moving a unit needs no record change.
* `unique: [['orgUnitId']]` is already accepted on a scoped resource (`resource/types.ts:504`),
  as a partial unique index over live rows.

## Owner decisions this ADR applies (verbatim, 2026-12-08)

Recorded in the plan, sections ٥, ٦ and ٧, from the owner's messages of 2026-12-08:

1. Unit creation: «الإضافات للمستويات الدنيا تأتي بقرار من الأعلى دائمًا», then the
   correction «القرار من فوق بمستويين، بمعنى الجد وليس الأب». The owner's example: in a busy
   restaurant the decision to add a new kitchen belongs to the branches manager or the
   regional manager, not to the restaurant manager, because the higher level sees the
   alternatives (spreading the load over other restaurants, a central kitchen, an outside
   contractor). No «طلب وحدة» document: the right sits with the higher level.
2. Unit code: «الرمز حقل في الوحدة». Its uniqueness scope: «قرار المعماري أو المالك».
3. Where a unit property lives: «هل هذه المعلومة يمكن تداولها وتشاركها مع تطبيقات موارد أخرى أو لا».
4. Questions delegated to the architect: allowed parent types («المعماري يقرر»), who
   creates units within the grandparent rule («المعماري يقرر»), deleting a unit that has
   profiles («المعماري والجودة يقرران»). The owner withdrew the question of who owns the
   type list in code as technical; the architect decides it.
5. Unit property format: «اسأل خبيرًا». The expert's answer is the three parts below.

Everything marked **Architect's decision** below is this ADR's own choice, open to the
owner's approval like the rest; it is not the owner's wording.

## Decision

The structure has three parts:

* `org_units` stays the only place for a unit's parent, name, type and code.
* The type is a declared list rich enough that no application needs a type of its own.
* Each application keeps its own unit properties in a unit profile resource it owns, one
  record per unit, which never holds a structural fact.

### 1. Declared unit types (5.1)

```ts
export default defineModule({
  name: 'organization',
  orgUnitTypes: [
    { key: 'region', label: { ar: 'منطقة' }, parents: [null] },
    { key: 'facility', label: { ar: 'منشأة' }, parents: ['region'] },
    { key: 'clinic', label: { ar: 'عيادة' }, parents: ['facility'] },
  ],
  orgUnitCode: { unique: 'type' },
  // ...
})
```

* `key` matches `/^[a-z][a-z0-9_]{0,39}$/` and is what `org_units.type` stores. `label` is
  a `Label` (Arabic required, as everywhere).
* **Architect's decision (Q1, owner of the list):** exactly one module declares
  `orgUnitTypes` and `orgUnitCode`: the organization application of the system. The
  registry throws at boot when a second module declares either. An application that needs
  a new type asks the domain architect, who adds it to that module (decision ladder rung 2
  of plan item 1.2). Reason: a list merged from several modules is the drift this ADR
  removes; one owner means one review point and one place to read.
* **Architect's decision (Q2, allowed parents):** each type may declare
  `parents?: readonly (string | null)[]`; `null` means the type may be a root. Omitted
  means any parent, root included (so a system can adopt types before it adopts parents).
  The registry refuses an unknown key in `parents`. The service checks it on create, move
  and retype, including each child's own `parents` against the unit's new type on retype.
  Reason: "a clinic only under a facility" is a structural fact; checked once in the
  service, no application re-checks it. Declaring it stays optional so existing trees are
  never rejected at upgrade.
* Create refuses an undeclared type (`422 E_ORG_TYPE`). The type input becomes a select of
  declared labels.
* **Retype** is a new operation, `OrgUnitsAdmin.retype(actorId, id, type)`, governed by
  the structural rule of §5. It refuses (`409 E_ORG_TYPE_CONFLICT`, naming the blocker)
  when the new type is not allowed under the parent, a child's type does not allow it as
  parent, a profile of the unit is limited to other types (§2), an `orgUnit` field value
  pointing at the unit is limited to other types (§4), or the code would collide in a
  `'type'` uniqueness scope (§3). It logs `retype` with `{ from, to }`.
* **Migration path.** A system that declares no types keeps free text exactly as today: no
  column, constraint or behaviour changes. Once types are declared, existing units with an
  undeclared type keep working (reads, scope, records) and the doctor reports them; the
  administrator fixes each with retype. Free text is never rewritten automatically.

### 2. Unit profiles (5.2)

```ts
export const facilityProfiles = defineResource({
  name: 'facility_profiles',
  label: { ar: 'ملف المنشأة' },
  orgUnitProfile: { types: ['facility'] },
  fields: { beds: { type: 'integer' }, licenseExpiry: { type: 'date' } },
})
```

* `orgUnitProfile` implies `scoped: true`. The record's `orgUnitId` is required, set on
  create and fixed afterwards: an update that changes it is refused
  (`422 E_PROFILE_UNIT_FIXED`). `scope.from` (scope inherited from a parent record) is
  refused on a profile.
* `types` is optional. When given, every key must be declared (§1) and create refuses a unit
  of another type (`422 E_PROFILE_TYPE`).
* `adula:resource:migration` adds the partial unique index on `org_unit_id` over live
  rows, the same index `unique: [['orgUnitId']]` produces today. This closes the "one
  record per unit" gap. A second live profile for one unit is `409`.
* A profile never stores a structural fact. The registry refuses a profile field whose key,
  case-insensitively, is `name`, `type`, `kind`, `code`, `parent`, `parentId` or `path`
  (`E_PROFILE_STRUCTURAL_FIELD`), and a `belongsTo` from a profile to another profile.
  A different concept takes a different key (`tradeName`, not `name`).
* Reads join the unit: the record shows the unit's name, type label and code from
  `org_units`, as `read.ts:308` already does for the name. Moving a unit changes nothing in
  a profile, since scope follows `org_units.path`.
* The unit page (new, `/org-units/:id`) shows the unit's facts and one tab per profile
  resource the reader may view; a missing profile shows the create action to those who
  may create it. A read helper, `orgUnitProfiles(ctx, unitId)`, returns each readable
  profile with its resource, so no application joins profile tables by hand.
* The property placement rule is the owner's criterion: «هل هذه المعلومة يمكن تداولها
  وتشاركها مع تطبيقات موارد أخرى أو لا». Shared means it lives with the unit; owned by one
  application means it lives in that application's profile. Technically "with the unit"
  is one of two things, never a column an application adds to `org_units`:
  1. a core column AdulaJS adds because every system needs it (the code, §3);
  2. a field in the profile owned by the organization application, which offers it to
     the others through its declared public interface (plan item 2.3). Example:
     coordinates.

### 3. The unit code (5.2أ)

* An additive kit migration adds `org_units.code varchar(32) NULL`. A code is trimmed,
  1–32 characters without spaces, compared case-insensitively; empty means none. Rename,
  move and delete do not touch it; `setCode(actorId, id, code | null)` changes it under
  the structural rule of §5 and logs `code` with `{ from, to }`.
* The uniqueness scope is declared, `orgUnitCode: { unique: 'system' | 'type' }`:
  `'system'` means one code names one unit in the whole system; `'type'` means one per type,
  so a network and a sector may share `KHN`. **Architect's decision:** undeclared means
  `'system'`, the strict scope, because relaxing later never fails while tightening may
  meet duplicates. Units without a code never collide.
* Enforcement is a unique index, `org_units_code_unique` on `lower(code)` or on
  `(type, lower(code))`, written into a project migration by `adula:resource:migration`
  when the declaration and the database differ. A switch from `'type'` to `'system'`
  refuses to run while duplicates exist and names them (the pattern of
  `users_email_identity`). The service also checks under the tree lock to return a clear
  `409 E_ORG_CODE_TAKEN` instead of a database error.
* Every write on `org_units` invalidates cached permissions. The code rarely changes, so
  this costs nothing; a frequently changing shared property belongs to option 2 of §2.

### 4. The `orgUnit` field type (5.2ب)

```ts
facility: { type: 'orgUnit', label: { ar: 'المنشأة' }, types: ['facility'], required: true }
```

* An integer column, foreign key to `org_units(id) ON DELETE RESTRICT`, indexed. It points
  at the unit itself, never at its profile: applications reference the unit, profiles hang
  off it.
* The picker lists units inside the actor's organization scope (their membership
  subtrees, as `scopedQuery`), filtered by `types`, showing name, code and the path of
  ancestor names. The server re-checks on every user write that the unit exists, has an
  allowed type and lies in the actor's scope (`422 E_ORG_UNIT_VALUE`); `systemSave` skips
  the scope check, never the type check.
* Lists, details, exports and print show the unit's name (with code when present). CSV
  import matches by code; with `orgUnitCode.unique: 'type'` the field must name exactly one
  type, otherwise the import refuses the column.
* `types` keys must be declared (§1), checked at boot.

### 5. Who changes the structure (5.2د)

The owner's rule, applied as the owner worded it: a unit is created under a parent only by
someone who holds the creation permission in the unit above that parent (the grandparent)
or higher. Nobody in the parent itself, nor in a sibling or child unit, has it. Units
directly under a root, which have no grandparent, are created by the system administrator.
No «طلب وحدة» document exists.

Mechanism:

* The permission is a role rule on subject `core.org_units` with one action per operation:
  `create`, `rename`, `code`, `retype`, `move`, `delete` (and `manage` for all). It is
  granted in the roles matrix like any rule, either deployment-wide (`user_roles.org_unit_id`
  null) or at a unit.
* A **position** is the parent under which a unit sits or will sit. The actor may act at
  position `P` when one of these holds:
  1. the actor `manage`s `all` (the system administrator), anywhere;
  2. `P` has a parent (so the new or changed unit has a grandparent) and the actor holds the
     action through a role assigned at a unit `X` that is a strict ancestor of `P`
     (`P.path <@ X.path` and `X <> P`), or through a deployment-wide assignment.
  A role assigned at `P` itself, at a sibling or at a descendant never qualifies. Creating
  a root, or a unit directly under a root, needs rule 1.
* The check reads `user_roles` and `role_rules` fresh inside the tree-lock transaction
  (like `administrationGuard`), not the cached actor, because `ActorStore` expands scoped
  rules only for registered scoped resources and the tree must not change under a stale
  ability. Disabled users and persons without sign-in (ADR 058) never qualify.
* **Architect's decision (Q5, which roles):** AdulaJS names no role. The permission is
  ordinary role data; the project's domain architect writes in `docs/domain-model.md` which
  roles at which level carry which structural action, and the owner approves it with the
  domain model. Out of the box only the system administrator holds it, so a new system
  behaves as today. Example for the owner's restaurant: the "regional manager" role,
  assigned at the region, gets `core.org_units: create`; the restaurant manager's role does
  not, and even if it did, an assignment at the restaurant cannot add a kitchen under it.
* **Architect's decision (move, retype, delete, rename, code):** the same rule governs
  every structural change, at the unit's current position; a move needs it at both the old
  and the new position. Reasons: a move takes a unit out of one branch and into another,
  which is the same decision as adding it there; retyping or deleting changes what the
  higher level planned; one rule is one sentence to explain and one function to test.
  Rename and code are included for the same reason and because the code identifies the
  unit to integrations; the owner may relax rename to the parent level later without
  changing anything else.
* The structure screen opens to anyone holding any `core.org_units` action and shows the
  subtrees where they may act, read-only elsewhere in their scope. Its actions appear only
  where the rule allows; the server checks again.

### 6. Deleting a unit (Q6)

**Architect's decision, with quality:** a unit is deleted only when nothing refers to it, as
today, and that now includes profiles (live or in the recycle bin) and `orgUnit` field
values. The refusal names each resource that still refers to it
(`409 E_ORG_HAS_RECORDS`, `E_ORG_HAS_REFERENCES`). AdulaJS never deletes another
application's profile with the unit. Reasons: a cascade would write into tables another
application owns (AGENTS rule 5), erase its audit trail and its activity, and turn a
mistaken click into silent data loss across applications. Deletion is for a unit created by
mistake; a unit that has history stays. Closing a unit that has history (a "closed" state
that hides it from pickers and creation) is not decided here; it is recorded in GAPS.md as
a follow-up.

### 7. Why applications never add columns to `org_units`

The core `code` column is AdulaJS's own; this concerns application columns.

* `org_units` is a core table; an application writing its schema breaks AGENTS rule 5.
* It is not a resource: no field permissions, no field activity, no `resources.schema`
  check, no soft delete.
* Application columns may collide with each other and stay after the application leaves.
* Every write on `org_units` invalidates every cached permission (`adula_invalidate_auth`),
  so editing one unit's coordinates would reload every user's ability.

### 8. The agent rule (5.2ج)

Added to `agent/AGENTS.template.md` and to the `schema-review` and `module-review` skills:

> No application stores a unit's type, name, parent or code. Reference the unit with an
> `orgUnit` field or a scoped resource's `orgUnitId`; keep application properties in an
> `orgUnitProfile`; ask the domain architect for a new unit type. Never add a column to
> `org_units`.

The registry enforces the profile part (§2); the review skills enforce the rest. This rule
lands after the Phase 1 governance changes to the same files, to avoid conflicting edits.

## Doctor checks

| Check | Fails or warns when |
|---|---|
| `org.types` | types are declared and a unit's type is not one of them (fail; names units and the retype remedy). Passes with a note when no types are declared. |
| `org.type_parents` | a unit sits under a parent whose type its type does not allow (fail). |
| `org.code_scope` | the code index is missing or differs from `orgUnitCode`, or duplicates exist in the declared scope (fail). |
| `org.profiles` | a profile's unit has a type outside its `types`, or a unit has two live profiles of one resource because the index is missing (fail). |
| `org.structure_roles` | a role carries a `core.org_units` action but is assigned only at units with no grandchildren, so the grant can never apply (warn). |

Boot-time registry errors (not doctor): two modules declare `orgUnitTypes` or
`orgUnitCode`; duplicate or malformed keys; unknown `parents`; unknown keys in a profile's
or an `orgUnit` field's `types`; a structural field key on a profile; `scope.from` on a
profile.

## Tests that prove each rule

PostgreSQL tests on the dedicated test database (never mocks or SQLite), plus browser tests
for the screens:

* Types: create refuses an undeclared type; a system without `orgUnitTypes` still creates
  free-text types; registry throws for two declaring modules, a duplicate key, an unknown
  parent key.
* Parents: a clinic under a region is refused on create, on move and on retype; a type with
  `parents` omitted is accepted anywhere; retype refused when a child's `parents` forbids
  the new type.
* Retype: logs `{ from, to }`; refused by a profile limited to the old type, by an
  `orgUnit` value limited to the old type, by a code collision in `'type'` scope.
* Structural rule, on a tree region → facility → clinic → kitchen: a role at the facility
  creating under the facility is refused; the same role creating under the clinic succeeds;
  a role at a sibling facility is refused; a role at the clinic creating under the clinic is
  refused; creating under the region (no grandparent) is refused for everyone but the
  administrator; a deployment-wide grant succeeds under the facility and is refused under
  the region; a disabled holder and a holder without sign-in are refused; a move needs the
  rule at both positions; rename, code, retype and delete follow the same matrix; the
  screen hides the action where the rule refuses it.
* Profiles: second live profile `409`; unit change on update refused; wrong unit type
  refused; structural field keys refused at boot; moving the unit changes neither profile
  nor its visibility to a reader of the new branch; the unit page shows only readable
  profile tabs.
* Code: `'system'` refuses `KHN` twice, `'type'` accepts it on two types and refuses it
  twice in one type, case-insensitively; switching scope with duplicates refuses and names
  them; units without code never collide.
* `orgUnit` field: picker and server refuse a unit outside the actor's scope and of a
  type outside `types`; import by code; deleting the referenced unit is refused naming the
  resource.
* Delete: refused while a profile exists, live or deleted, and while an `orgUnit` value
  points at the unit; a unit with nothing attached is deleted and logged.
* Doctor: each check above, passing and failing, on a fixture database.
* Upgrade: the genuine upgrade test from the last published version runs the kit migration
  on a tree with free-text types and leaves every existing behaviour unchanged.

## Implementation pull requests

Each merges to `main` alone with a CHANGELOG Unreleased entry; all are additive and ship
in minor releases.

1. **Unit types and allowed parents**: `orgUnitTypes`, registry checks, create check, the
   type select, `retype`, doctor `org.types` and `org.type_parents`.
2. **Structural rule**: `core.org_units` actions in the roles matrix, the grandparent check
   in every `OrgUnitsAdmin` write, routes outside the administrator-only group, the scoped
   structure screen, doctor `org.structure_roles`.
3. **Unit code**: kit migration, `orgUnitCode`, `setCode`, the index generator, doctor
   `org.code_scope`, code in pickers, search and display.
4. **Unit profiles**: `orgUnitProfile`, the fixed unit, the unique index, structural-field
   refusal, the unit page and `orgUnitProfiles`, deletion refusal, doctor `org.profiles`.
5. **`orgUnit` field**: field type, column, picker, server checks, import by code, deletion
   refusal.
6. **Agent rule and catalogue**: AGENTS template rule, `schema-review` and `module-review`
   items, `capabilities.md`, `docs/resources.md` and the Arabic docs, GAPS.md entry for
   closing a unit. After the Phase 1 governance pull requests.

Order: 1 before 4 and 5 (they validate declared keys); 2 and 3 are independent of the
others.

## Consequences

* Applications reference units, never mirrors; a second hierarchy has no place to live.
* Showing a whole unit joins each profile table; the read helper covers it, at one query per
  profile resource.
* Nothing stops an application from inventing its own "kind" field on a non-profile
  resource; the agent rule and the architect's review catch it, not the registry.
* Delegating structural rights is now possible without making anyone a system
  administrator, and a parent's manager can never add units under it, as the owner decided.
* A unit that ever had a profile cannot be deleted; closing such a unit needs the follow-up
  in GAPS.md.

## Addendum: owner's decisions on the security review of §5 (2026-12-15)

The security review of the structural rule (#249) raised two points; the owner answered,
verbatim: «١ب، ٢ب».

* **1b:** every move of a unit that would widen what the mover sees is refused
  (`403 E_ORG_STRUCTURE`, the same message). Record scope follows the mover's memberships;
  a unit outside them (wholly, or with only part of its subtree inside) may not land inside
  them. `OrgUnitsAdmin.move` reads the memberships fresh under the tree lock. Moves that keep
  or narrow the mover's scope are unaffected.
* **2b:** the second factor that the system requires of administrators is required of
  anyone holding a structural action deployment-wide, not of administrators only. A grant at
  a unit is not deployment-wide and is not asked.

## Implementation notes (2026-12-27)

Differences between the text above and the implementation (PRs #255 to #279), recorded after
an audit against the code. They change no decision.

* **The unit page** is `/admin/org-units/:id` (`apps/reference/start/routes.ts`, the
  `org-units/:id` route of the structure group under the `admin` prefix), not
  `/org-units/:id` as §2 says. It sits beside the structure screen at `/admin/org-units`.
* **Import of an `orgUnit` field with `orgUnitCode.unique: 'type'`** (§4): the rule "the
  field must name exactly one type" is enforced when the import targets are built
  (`ImportBatches.targets`, `src/integrations/imports.ts`). A field with no `types` or with
  more than one type is left out of the importable columns, so the file's column is never
  mapped to it, and a mapping that names it is refused at start (`422 E_IMPORT_MAPPING`).
  With the `'system'` scope every `orgUnit` field imports by code. Covered by
  `packages/adula/tests/org_unit_field.spec.ts`.
* **Upgrade test** (Tests, last item): `scripts/test-upgrade.mjs` writes a tree with
  free-text types on the baseline and asserts after the upgrade that the types and paths are
  unchanged, `org_units.code` exists and is null for those units, and doctor reports
  `PASS org.types` with its note that no module declares `orgUnitTypes`.
