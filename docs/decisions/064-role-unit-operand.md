# ADR 064 — The role's unit as a condition operand

Date: 2026-12-15. Status: accepted by the owner on 2026-12-15 («أعتمد الاثنين», approving
this fix together with the Phase 6 domain model). Amends ADR 059 (relation conditions) and
the unit assignments of ADR 014.

## Context

Phase 6 of the integrated-applications plan accepts on a manager's right over records of the
manager's unit «بشرط عبر العلاقة». In AdulaJS such a manager is a role assigned at a unit
(ADR 057 §5, `RoleHolders`). Two limits met there:

* A unit assignment widens a rule only for `scoped` resources, by adding the unit's `orgPath`
  (`src/auth/actor_store.ts`). A record that reaches its unit through a linked record, or
  through an `orgUnit` field, is not scoped, so the assignment granted nothing on it.
* ADR 059 operands are constants or `$actor.id`. `{ 'parent.unit': X }` therefore needed one
  deployment-wide role per unit with the unit's id written in it: a role per unit, invisible
  to `RoleHolders.at(unit, …)` and to the structure rule, and stale when a unit is added.

## Decision

1. **Operand.** `'$role.unit'` (`ROLE_UNIT`) names the unit the role is assigned at and its
   descendants. It is accepted on `orgUnit` fields only, of the rule's resource or across one
   belongsTo level (`{ unit: '$role.unit' }`, `{ 'parent.unit': '$role.unit' }`).
2. **Form.** Alone: `'$role.unit'` or `{ $eq: '$role.unit' }`. Other operators and arrays are
   refused, and so are deny (inverted) rules: a deployment-wide assignment names no unit, so a
   denial would deny nothing.
3. **Resolution.** `ActorStore.load` replaces it, per unit assignment, with
   `{ $in: [ids of org_units whose path <@ the assignment path] }`. SQL and CASL then compare
   plain integers; ADR 059's `EXISTS` and `loadRelated` are unchanged. Every write on
   `org_units` bumps `authorization_revision`, so the cached list follows new units and moves.
4. **Reach.** A rule with the operand applies to its resource whether or not it is scoped; on
   a scoped resource the organization scope (`orgPath`) is still added, as for any unit
   assignment.
5. **Fail closed.** A deployment-wide assignment drops the rule (it grants nothing). A stored
   rule the subject cannot evaluate (unknown resource, wrong field) is dropped; a stored deny
   rule that cannot be resolved denies the subject entirely. Unresolved, the operand is refused
   by `buildAbility` and `conditionSql`. `RolesAdmin.setRule` (422 `E_RULE_CONDITIONS`) and
   `ResourceRegistry.register` (module default roles) refuse every misuse of decisions 1 and 2.
6. **Role screen.** The rule dialog offers «وحدة الدور» on `orgUnit` fields, own and
   «relation › field», which the matrix already lists with their type; `MatrixField` is
   unchanged.

## Consequences

* One role, assigned at several units, governs in each unit the records of that unit; its
  holders are the role's holders at those units, so `RoleHolders` and workflows see them.
* No value is copied: a record keeps only its link to the record that carries the unit.
* A role assigned higher in the tree reaches every unit below it with the same rule.

## Accepted risks

* The unit list is materialized per assignment. A very large subtree carries a long `$in`
  list in the cached actor; acceptable at the sizes AdulaJS targets, and replaceable by a path
  predicate later without changing the operand.
* Packed client rules are UI hints only, as in ADR 059.

Evidence: `packages/adula/tests/role_unit_conditions.spec.ts` on PostgreSQL: SQL equals CASL,
the subtree, another unit refused for read, create and relink, a new unit joining, the
deployment-wide assignment granting nothing, and every refusal at save and registration.
