# ADR 059 — Role conditions across one belongsTo level

Date: 2026-12-09. Status: accepted. It implements item 2.1 of the integrated-applications plan,
which the owner approved: «شروط الصلاحيات عبر علاقة `belongsTo` بمستوى واحد … ويبقى الفشل
مغلقًا». The details below (EXISTS semantics, refusing deny rules on a relation, the loading
contract) are the security architect's decisions under that plan, reviewed by the coordinator;
they are not owner decisions.

The trial project سند copied a doctor's account, speciality and facility into three resources
because role conditions accepted only the resource's own fields (`copies.ts`: «role conditions
do not cross relations»). ADR 002 rejected nested relation predicates until a reviewed compiler
supported them. This ADR is that compiler, limited to one level.

## Decisions

1. **Syntax.** A condition key `<relation>.<field>` names a field of the record a `belongsTo`
   field links to: `{ 'plan.clinician': '$actor.id' }`, `{ 'employee.facility': 'KHN' }`.
   The operators and operand rules are those of the target field (ADR 002, ADR 032).
2. **SQL.** Each predicate becomes
   `EXISTS (SELECT 1 FROM <target> AS adula_related WHERE adula_related.id = r.<fk column>
   AND adula_related.deleted_at IS NULL AND <predicate>)`. Table and columns are definition
   identifiers bound with `??`; operands are bound with `?`.
3. **Semantics.** A relation predicate holds only while the linked record exists and is live.
   An empty link, a missing target or a soft-deleted target matches nothing, including `$ne`
   and `null`. Inverted rules cannot use a relation path: emptying or deleting the link would
   lift the denial (refused by `buildAbility`, `RolesAdmin` and the registry). The related record's own
   organization scope and rules do not apply: the condition reads a value, it does not show
   the record.
4. **CASL.** Record checks read the same live target record. `loadRelated(db, resource,
   records, ability)` loads, per belongsTo field the rules use, the target fields into a
   symbol-keyed entry of each record (never serialized, persisted or diffed). The matcher
   throws when a record with a link has no entry, or an entry loaded for another link, so a
   path that forgot to load, or a write that changed the link, cannot answer silently. Every
   kit path loads it: lists, record reads, related rows, inline children, writes (the
   candidate before and after hooks), lifecycle transitions, restore and bulk actions.
5. **Fail closed at definition time.** A path deeper than one level, a first segment that is
   not a belongsTo field, an unregistered target, an unknown target field, `orgPath`, a
   standard column the target lacks, or `'$actor.id'` on a target field that is not a user
   field, `createdBy` or `updatedBy`, is refused by `RolesAdmin.setRule` (422
   `E_RULE_CONDITIONS`), by `ResourceRegistry.register` for module default roles, and by
   `conditionSql` when no resource lookup is given (choices and `aggregate()` keep own
   fields only).
6. **Role screen.** The matrix offers every conditionable target field of each belongsTo as
   `<relation>.<field>`, labelled «relation › field», with the current-user toggle where it
   applies.

## Consequences

- Applications grant by the linked record instead of copying its values; reassigning the
  plan's clinician changes access at once.
- `buildAbility(rules, schemas)` checks every relation path against the definitions, so a
  role saved before an upgrade removed or retyped its target field is refused (fail closed)
  instead of reading the missing value as null in CASL while SQL refuses it.

## Accepted risks

- **No row lock between check and write.** A write reads the linked record without locking
  it; a concurrent change to that record's field can land between the check and the commit.
  Low: the same holds for other read-then-check paths.
- **A condition can reveal a target value.** Whether a record is granted tells the actor
  something about a field of the linked record that the actor may not read.
- **Editors of the target field grant access indirectly.** Whoever may change
  `plan.clinician` decides who may act on the plan's sessions; role design must treat that
  field as an authorization input.
- **Packed client rules are UI hints only.** They do not evaluate relation paths; the server
  decides.
- One query per relation per batch of records; no cost when no rule crosses a relation.
- Evidence: `packages/adula/tests/relation_conditions.spec.ts` on PostgreSQL compares SQL and
  CASL for every operator, null, soft delete and inverted rules, and covers lists, reads,
  creates, link changes and the refusals.
