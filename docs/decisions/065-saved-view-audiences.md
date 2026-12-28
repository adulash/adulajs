# ADR 065 — Saved view audiences and the share action

Date: 2026-12-27. Status: accepted within the authorization goal (#132, #147, #149, #218);
the owner's acceptance in #147: a shared view appears only to its audience, and a user
without the share permission cannot publish one and is not offered the option. Amends the
saved views of ADR 046 and ADR 063.

## Context

A saved view was private or shared, and a shared view reached every reader of the resource.
Publishing one took the right to update the resource's records (`canShare` in
`src/core/saved_views.ts`). Two limits met there:

* A view meant for one team reached the whole organization, and the only way to narrow it was
  to keep it private.
* The right to publish views was tied to the right to change records. A role could not let
  a supervisor publish views without letting the supervisor edit records, nor the reverse.

## Decision

1. **Storage.** `saved_views` gains two nullable columns, `audience_roles integer[]` and
   `audience_units integer[]` (migration `1770000000062_saved_view_audiences`). Null means no
   limit on that dimension, so every view stored before the migration keeps reaching every
   reader. A private view stores neither.
2. **Arrays and not a join table.** A join table with foreign keys would cascade on a role or
   unit deletion: the last audience row removed would turn the view back into one without an
   audience, which reaches everybody. With arrays nothing cascades. A role or unit id that
   no longer exists matches nobody, so a deletion narrows a view and never widens it. Ids are
   never reused, since roles and units take serial ids.
3. **Matching.** A reader other than the author matches when, for each dimension present:
   * roles: the reader holds one of the roles, at a deployment-wide or a unit assignment;
   * units: the reader is a member of one of the units or of a unit below it.

   The dimensions combine with AND, and each list with OR. `SavedViews.list` filters in SQL
   with the array overlap and an `ltree` ancestor test on the reader's memberships. The author
   always lists the view, with its audience; a colleague never receives the audience.
4. **Audience options.** `SavedViews.audienceOptions(resource, actor)` offers what #124 lets
   the actor see of the organization:
   * units within the actor's organization scope: the actor's units and those below them;
   * roles held deployment-wide, or held at a unit the actor's scope names (the actor's units,
     their ancestors and their descendants).

   `save` refuses any other id, a malformed list or more than 50 ids per list with
   422 `E_VIEW_AUDIENCE`. Units are limited to the actor's own subtree, because an ancestor
   unit would reach sibling units outside it.
5. **The share action.** `share` is a per-resource action, offered by `RolesAdmin.matrix()` on
   every resource that has the `savedViews` feature and on the all-resources row. `setRule`,
   `validateRule` and module `defaultRoles` accept it there and refuse it elsewhere. It takes
   no field list (422 `E_RULE_FIELDS`) and no conditions (422 `E_RULE_CONDITIONS`): sharing is
   checked on the resource and never on a record, so a conditional denial would deny nothing
   and a conditional allow would act everywhere. `manage` grants it, as it grants every action.
6. **Who may share.** Saving `shared: true` without `share` on the resource is
   403 `E_FORBIDDEN`, and so is `audienceOptions`. `describe()` returns `canShareViews`, so
   the list offers the shared option only to actors who hold the action.
7. **Who is reached.** A colleague's shared view is listed only while its author still holds
   `share` on the resource, as it was with `update`. An author who loses the right keeps the
   view, and colleagues stop seeing it. Re-saving a shared view without `audience` keeps the
   stored audience; null or empty lists clear it.
8. **Backfill.** Sharing is checked on the resource, as `update` was: a type-level check
   that names no record and no field. The migration mirrors every `update` rule on a subject
   (other than the people, structure and assistant subjects) as a `share` rule with the same
   role, subject, inverted flag and stored conditions, a JSON `null` included, and skips only
   an identical `share` rule that already exists. ActorStore keeps, drops, widens or resolves
   a rule by its subject, conditions and assignment, never by its action, so each copy reaches
   the ability exactly as its source does: a `'$role.unit'` allow is dropped on a
   deployment-wide assignment, a `'$role.unit'` denial there becomes unconditional, and a unit
   assignment adds the unit's path to both. CASL then answers `share` from the copies as it
   answered `update` from their sources. Two parts that cannot change that answer are left
   out: an allow keeps no field list (a field-limited allow still grants the type-level
   check), and a denial with a field list is not copied (it never matched a check without a
   field). `manage` rules grant and deny `share` as they did `update`, so they are not copied.
   Who may share, and so who sees existing shared views, is the same after the upgrade. These
   copies are the only `share` rules with conditions; an administrator can remove them in the
   role matrix but not add new ones.

## Consequences

* A resource that declares no `update` action could not be shared by anyone before. A role
  holding `share` there, through `manage`, `share` on all resources or a rule of its own, can
  now share it. This is the only change in who may share, and it applies to resources where
  sharing had no meaning before.
* Roles created after the upgrade no longer share through `update` alone; an administrator
  grants `share` in the role matrix.
* The HTTP routes and the list interface take the audience in later changes of #147.

## Implementation note (HTTP audience options)

`GET /resources/:resource/views/audience` labels each unit with its ancestors, as the
`orgUnit` picker does (ADR 057 §4): every unit carries `path`, the names from the root down
to the unit joined by « / », so two units with the same name in different branches can be
told apart. The picker's `ancestors` leaves the unit itself out; `path` includes it.
