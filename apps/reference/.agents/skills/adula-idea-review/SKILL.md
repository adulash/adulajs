---
name: idea-review
description: Translate a new application (a module under app/modules) or workflow into existing AdulaJS resources and declared extension points before writing code.
---

Use for a new application or workflow. A new resource or page goes through the
domain-architect skill's decision ladder. Only a field that stores a new fact in the resource
that owns its concept needs neither; a value the system can compute from existing data
(rung 1, such as «في إجازة» from leave records) or a copy of another resource's value still
goes to the domain architect.

0. Climb the decision ladder of the domain-architect skill first and stop at the first rung
   that suffices: (1) show existing data in a new place without storing it; (2) a field in an
   existing resource, in this application or in an older application that owns the concept;
   (3) a tab or page in an existing application, even another one; (4) a new resource in an
   existing application; (5) a new application. Write why each earlier rung is not enough.
   A requested "application" may become an extension of an existing one (rungs 3 and 4).
   Continue below only for what remains a new application or workflow, and record the result
   in docs/domain-model.md.
1. Run `node ace adula:capabilities` and read the output: AdulaJS field types, services,
   workflow steps, extension points, what is outside AdulaJS, and this project's
   registered modules, resources and workflows. Read docs/decisions and GAPS.md.
2. Read docs/domain-model.md. Find existing concepts with the same meaning and their owner
   resources; reference them with belongsTo or user fields and read them through the owner's
   interface. Never duplicate a table owned by another module or copy its values; a copy
   that AdulaJS forces cites a registered GAPS.md entry.
3. Produce a compact blueprint:
   - module name, `dependsOn`, owned resources with `scoped` stated explicitly;
   - fields with AdulaJS types, required/unique/searchable/filterable, permission levels,
     hidden fields, lookups (groups and keys) and sequences;
   - submittable documents and their workflow as steps (condition, update, notify,
     approval, delay, http, end) with approvers by role;
   - events consumed and emitted, listeners (idempotent) and any webhooks;
   - role rules per action, including conditions from the six operators;
   - the concepts it owns and reads, what it offers other applications, and the record
     features of each resource with the reason for each;
   - acceptance tests: 403/404/uniqueness/scope from the generator plus the
     business rules.
4. Classify each requirement: **now** (AdulaJS capability), **extension** (hooks, page
   override, listener, workflow), or **outside AdulaJS** (record it in GAPS.md
   with Needed by, Tried, Blocked because, Proposed AdulaJS change, Workaround).
5. Never design a dynamic field editor, runtime plugin loader, visual workflow editor
   or a second tenant model. An already-approved plan authorizes its modules; do not
   ask to approve them again.

Write "owner decision" only with the owner's quoted words and the date; record what you
suggest as a proposal until the owner approves it.

After implementation, run the reviewers: domain-review, module-review, security-review,
schema-review, ui-review and perf-review.
