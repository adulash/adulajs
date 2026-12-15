---
name: schema-review
description: Review migrations and resource definitions for integrity and evolution.
---

Check, citing file and line:

- Migrations are additive (expand/contract): no drop or rename of a column still
  read by the previous release; AdulaJS migrations are never edited after release.
- Standard columns come from the generator (`id`, `org_unit_id` when scoped,
  `created_by`, `updated_by`, timestamps, `deleted_at`, `version`, `doc_status`,
  `amended_from_id`); they are not hand-edited.
- Every foreign key is indexed and `restrict` on delete (cascade only inside the
  same module); `(org_unit_id, deleted_at)` exists for scoped tables.
- Unique rules are partial (`WHERE deleted_at IS NULL`); searchable fields produce
  the generated tsvector with a GIN index.
- Money is bigint minor units; dates use `date`, instants `timestamptz`; changeable
  lists are lookups, numbering uses sequences.
- The definition's `form`, `list`, `show` and `serialize` match the columns, and
  generated contract tests cover 403/404/uniqueness/scope.
- Every new table's resource is listed in docs/domain-model.md with its decision ladder rung and
  reason, and each concept it owns has no other owner resource (`node ace adula:doctor`).
- A field that repeats a value of another resource (a name, unit, specialty or account
  copied from its owner) cites a registered GAPS.md entry that justifies the copy; without
  one it is a blocking finding.
- A unit's type, name, parent or code, or a person's name, e-mail or sign-in, stored in an
  application (a column, a copied field or a parallel units or people table) is a blocking
  finding: reference the unit with an `orgUnit` field or `orgUnitId` and keep the
  application's unit properties in an `orgUnitProfile`; reference the person with a `user`
  field and keep the application's data about a person in a `personProfile` (ADR 057, ADR 058).
  A column added to `org_units` is a blocking finding; a new unit type goes to the domain
  architect.
- A raw read of another application's tables (a query on a table the application does not
  own) is listed under the owner's Application interfaces in docs/domain-model.md. Once
  `node ace adula:capabilities` lists declared application interfaces, a raw read outside
  the owner's declared interface is a blocking finding.
- Any workaround of an AdulaJS limit carries its GAPS.md number next to the code; without
  one it is a blocking finding.

Verdict: accept, or blocking findings with the corrected migration.
