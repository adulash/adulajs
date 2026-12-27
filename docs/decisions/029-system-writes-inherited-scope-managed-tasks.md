# ADR 029 — System writes, inherited scope and managed assignments (1.1.0)

Date: 2026-09-29. Status: accepted by the owner for 1.1.0. After the decisions were explained, the owner
stated in conversation: "موافق، ادمج #53 بعد نجاح CI" (agreed; merge #53 after CI passes).
The closing-note rule in decision 3 was also set by the owner.

Issues #44, #45 and #51 came from an independent consumer: clinic supervisory-visit
modules with 20 resources, 14 listeners and 9 custom pages. Each workaround in those
issues reimplemented kit rules in module code. All three are additive minor changes.

## Decisions

1. **`ResourceService.systemSave(name, values, id, { actorId, trx, reason, version })`.**
   Module code sometimes decides a write itself: a state transition, a snapshot, or a
   listener update. That write goes through the same `persist` path as `save()`: the
   validator, hooks, required, lookup, relation and attachment-ownership checks,
   sequences, versioning, the activity log with field history, and the outbox event.
   It skips only the actor's role rules and organization scope. It may write any
   stored field except sequences and inline children, and updates are merged into the
   stored record before the validator runs. Submitted documents stay locked.
   The activity entry records `system: true` and the reason. The result is the full
   stored record; module code must not send it to users unfiltered. There is no bulk
   variant yet: one event per row keeps the listener contract unchanged.
2. **`scope: { from: '<belongsTo field>' }`.** A scoped record can inherit its unit
   from a required parent that is itself scoped. The unit is copied from the parent
   before authorization. The actor must be able to view the parent, and must be allowed
   to create or update in its unit. The unit is recomputed after `beforeSave`, because
   a hook may change the parent. `orgUnitId` is not writable for such resources: the
   API refuses it, the editor returns `scopeFrom` and no unit options, the generated
   form hides the picker, imports and OpenAPI omit the unit, and the contract helper
   does not send it. `ResourceService.rehome(parent, id, options)` moves the children
   of a moved parent through `systemSave`. It is idempotent and meant for a listener
   on the parent's `updated` event.
3. **Managed assignments and closing notes.** `Assignments.create(db, { managed: true })`
   marks a task that represents open work on the record. Module code closes it with
   `Assignments.close(resource, recordId, { actorId, outcome, reason, trx })`. The close
   is recorded in the record's activity log (`assignment_closed`) with the reason, and
   the assigner or the assignee is notified as for a manual close.
   The owner then decided: "يجب اضافة ملاحظة على الاقل لأغلاقها وليس فور ضغط الزر" and
   "للمستخدم حرية ابقائها اختيارية او الزامية حسب تطبيقه او وجهة نظره". So pressing
   «تم الإنجاز» or «إلغاء المهمة» never closes a task at once: a dialog asks for a
   closing note, and `complete(id, actor, outcome, { note })` stores it as the close
   reason. Each application sets the policy with
   `new Assignments(db, resources, actors, { closeNote: 'optional' | 'required' })`.
   The default is `optional`, which keeps 1.0 behavior for API clients. A managed task
   may also be closed by hand, but only with a note, and that note goes to the
   record's activity log.
   The additive kit migration `1770000000011_kit_managed_assignments` adds `managed`
   and `close_reason`.

## Consequences

- `pnpm check:api` reports the widened `Resource`, `ResourceEditor`, `Assignment`,
  `createResourceController` and `recordMutation` types as changed. Each change only
  adds optional input or new output, so it is a minor change, and the snapshot was
  updated.
- Test-only consumers: the `order_deliveries` fixture resource inherits its scope from
  `orders` and runs the HTTP security contract. Kit tests on PostgreSQL cover system
  writes, inherited scope, re-homing and managed assignments.
- Not included: a declared record action for managed tasks (it depends on #48, create
  defaults), and user-only fields excluded from system writes.

## Amendment, 2026-09-29: system writes stay out of request handlers

`systemSave` and `rehome` skip role rules, so a controller or route that calls them
would let a user write past the unified authorization. The owner approved a guard
("نعم، نفّذ ذلك"):

- the ESLint rule `adula/no-system-save-in-controllers` rejects these calls in
  `app/controllers`, `app/modules/*/controllers` and `start/routes`. The reference
  configuration and new applications enable it;
- managed AGENTS rule 10 states that these calls belong in listeners and module
  services after an explicit authorization.

## Addendum (2.3.0): naming the missing parent rule

Creating or updating a `scope.from` child still requires `view` on its parent. The refusal
now names both resources («حفظ <child> يتطلب صلاحية عرض <parent>»), and `adula:doctor` and
`adula:install` warn about roles that may create or update such a child without any view
rule on its parent (#140). A parent outside the actor's scope stays 404.

## Addendum (#234): one answer for every refused link

The owner decided on 2026-12-10: «يتم توضيح ايضا سبب الرفض مثل لايوجد صلاحية لعرض السجل
المرتبط، على ان المعماري يجب عند عمله ان يتأكد من ترابط الامور وعملها بشكل جيد».

A `scope.from` parent the writer may not view is now refused like a missing or out-of-scope
parent: the same 422 `E_VALIDATION_ERROR` on the parent field, with the message «السجل
المرتبط غير موجود أو لا تملك صلاحية عرضه», which replaces the 403 of the 2.3.0 addendum. The
message names both causes without saying which one applies, so the answer reveals nothing
about records the writer may not see. Every other link (`belongsTo`) already answered this
way (#130). An update that keeps its parent unchanged keeps the record's unit whether that
parent is now missing, out of scope or hidden, so the three stay indistinguishable there too;
choosing a new parent always requires viewing it.

The administrator learns the cause from the server: `ResourceService` takes a `report`
option that receives each refusal caused by a missing `view` permission (resource, field,
linked resource, `no-rule` or `conditions`, actor id; no record values). New applications
pass the application logger; without the option it goes to `console.warn`. A missing or
out-of-scope link is not reported, since the lookup cannot tell them apart without a second
query. `adula:doctor` keeps `roles.scope_parents`, and the domain architect checks, for every
link, that the roles that write it can view the linked record.

## Addendum (#132): optional parents and the root fallback

A scoped record may live in the unit of the narrowest of several optional parents, for
example an order in its site's unit, else its area's, else the organization root. Before,
`scope.from` needed one required parent, and a `beforeSave` that chose the unit came too
late: the create was authorized on the client's `orgUnitId` first, so the form kept a unit
picker for a value the hook overwrote, and `rehome` did not follow the other parents.

`scope` now takes `{ from, or?, fallback? }`:

- `or` lists further belongsTo parents. The first non-empty one of `from`, then `or` in
  declared order, decides the unit, before any authorization, exactly as `from` alone does.
  The writer must be able to view the deciding parent; one that is missing or hidden is a
  422 on that field (#234). An update that keeps the same deciding parent (same field, same
  id) keeps the stored unit (#130); a parent that newly decides, for example the area once
  the site is cleared, is always checked. `locate()` runs again after `beforeSave`, so a hook
  that changes a parent moves the unit.
- `fallback: 'root'` places a record with no parent in the single root unit. With several
  roots the write is `422 E_SCOPE_ROOT`; when the root lies outside the writer's scope, or
  when no fallback is declared, it is a 422 on `from`. System writes skip the scope check.
- With `or` or `fallback`, `from` may be an optional belongsTo. Without them it stays
  required, and existing declarations keep their behaviour, errors and types.
- The client never sends `orgUnitId` (`422 E_FIELD_NOT_WRITABLE`), `editor()` returns
  `scopeFrom` and no `orgUnits`, so forms show no unit picker.
- `ResourceService.rehome('<parent resource>', id)` moves only the records that parent
  decides: for an `or` parent, those whose earlier parents are empty. A listener on each
  parent's `updated` event calls it, as for `from`.
- Boot refuses an `or` field that is not a belongsTo, one that repeats `from` or another
  entry, an empty `or`, a parent resource that is not scoped, a `fallback` other than
  `'root'`, and `or` or `fallback` on an `orgUnitProfile`. `adula:doctor`
  `roles.scope_parents` warns for every listed parent that a writing role cannot view.

Decisions: `from` stays a `string` and is not widened to an array, so code that reads
`scope.from` keeps working; there is no `resolveUnit` hook, because a declaration lets
`rehome`, the doctor and the forms know the parents. The extra parents are named `or`, not
`then`. `'root'` means the single root unit; choosing among several roots is refused rather
than guessed. Out of scope: the deepest-path choice, rehome without a listener, and checking
that the parents agree with each other.
