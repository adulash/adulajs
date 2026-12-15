---
name: module-review
description: Review a module's boundaries, dependencies, events and scope before merging.
---

Check, citing file and line for every finding:

- The module lives in `app/modules/<name>` and is registered in `start/modules.ts`
  after every module it depends on; `dependsOn` lists each module whose resources
  it references. `ResourceRegistry.register` must accept the order.
- It writes only its own tables. Cross-module effects happen in idempotent
  listeners (`consumeEvent` + processed_events), never by importing another
  module's controllers or services. Heavy listeners dispatch jobs.
- Every resource declares `scoped`. Central (`scoped: false`) resources are
  justified; scoped ones rely on AdulaJS's organization scope, not custom filters.
- Documents that need approval use `submittable: true` and a module workflow; the
  operational status is a lookup separate from `docStatus`.
- No AdulaJS service is re-implemented under another name (notify, sequence, settings,
  assignments, comments, imports, webhooks, workflows).
- Educational fixtures are not imported by the application.
- Every resource is listed in docs/domain-model.md with its decision ladder rung and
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
- Units are created, renamed, coded, retyped, moved and deleted only through `OrgUnitsAdmin`,
  never by writing `org_units`; a role that carries a `core.org_units` action is named in
  docs/domain-model.md with the level it is assigned at (ADR 057 §5).
- A raw read of another application's tables (a query on a table the application does not
  own) is listed under the owner's Application interfaces in docs/domain-model.md. Once
  `node ace adula:capabilities` lists declared application interfaces, a raw read outside
  the owner's declared interface is a blocking finding.
- Any workaround of an AdulaJS limit carries its GAPS.md number next to the code; without
  one it is a blocking finding.

Verdict: accept, or a numbered list of blocking findings.
