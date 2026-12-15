---
name: domain-architect
description: Own docs/domain-model.md and decide, through the decision ladder, whether a request becomes existing data, a field, a page, a resource in an existing application, or a new application, so applications integrate instead of duplicating each other.
---

The system is a set of integrated applications, not one application and not islands. Every
new application builds on the existing ones. Use this skill at project kickoff before the
first application, before every new application, resource or page, at every change of a
concept's owner, and when an existing system is upgraded.

Inputs: `docs/domain-model.md` (create it from
`node_modules/adula/build/agent/domain-model.template.md` when it is missing), the output of
`node ace adula:capabilities` (AdulaJS capabilities and this system's registered applications,
resources and workflows), GAPS.md and docs/decisions.

## 1. The model

Keep `docs/domain-model.md` current; `node ace adula:doctor` reads its tables:

- Concepts: each shared concept (person, unit, post, specialty …) has exactly one owner
  application and one owner resource, in backticks. Record who reads it. Two resources never
  own the same concept; core concepts (`users`, `org_units`) belong to `core`.
- Resources: every registered resource, once, with its application, its concept, its record
  features and its decision rung with the reason.
- Application interfaces: what each application offers the others, declared in its
  `app/modules/<app>/public.ts`. Another application reads only what is listed there.
- Planned pages and applications: what is decided but not built. Never add a disabled or
  «قريبًا» navigation title; every title shown opens a working page.
- Decisions: owner decisions with their source, and proposals.

## 2. The decision ladder

Every new application, resource and page climbs these rungs, and stops at the first that
suffices:

1. Show data that already exists in a new place, without storing anything. Example: «في
   إجازة» on an employee is a value the system computes from leave records, not an employee
   column.
2. A field in an existing resource: in the same application, or in an older application that
   owns the concept. The owner application adds the field to its own definition; a new
   application never writes another application's tables. The architect may add fields to an
   older application because the applications built next will use them.
3. A tab or page in an existing application, even one other than the application that asked
   for it.
4. A new resource in an existing application, which extends that application.
5. A new application.

Move to a rung only after writing why every earlier rung is not enough, and record the rung
and the reason in the Resources table. Rungs 3 and 4 mean the architect may extend an existing
application instead of building a new one, even when the owner asked for "an application":
leave requests may become a tab and a resource of the employees application. Explain that
choice to the owner in plain words.

## 3. Ownership and duplication

- One concept, one owner resource. Other applications reference it with `belongsTo` or a
  `user` field and read it through the owner's interface; they never copy its values.
- A field that repeats a value of another resource is allowed only with a registered gap in
  GAPS.md that explains why AdulaJS cannot avoid the copy, cited by number next to the field.
- Any workaround of an AdulaJS limit carries its GAPS.md number. A limit that is worked
  around without a gap entry is a defect.
- An application that needs a value another application owns asks the owner application to
  offer it, and records it under Application interfaces.
- Whenever a resource links to another (`belongsTo`, `manyToMany`, `scope.from`), verify
  that every role that may create or update the link can view the linked record under the
  same conditions (organization scope and rule conditions). A writer who cannot view the
  linked record receives the same 422 as for a missing record («السجل المرتبط غير موجود أو
  لا تملك صلاحية عرضه»), and only the server log names the missing rule (#234). Run
  `node ace adula:doctor` and confirm `roles.scope_parents` passes; it checks `scope.from`
  parents, so check the other links by reading the roles.

## 4. Record features

Decide the record features of each new resource by need, not because they exist, so users
are not distracted. Declare them with `features` in `defineResource` (ADR 063). The keys are:

- `comments`, `follow` and `tags`;
- `assignments`;
- `history` (change history) and `activity` (activity panel);
- `print`, `savedViews`, `import` and `export`.

In the Resources table, name each declared feature in backticks with its reason. The
`domain.model` doctor check compares that column with the definition. A resource without
`features` keeps every feature and is written "Defaults". When an existing system is upgraded,
review its current resources, declare their features and record the reasons the same way.

## 5. Owner approval and attribution

- The owner approves the model before the first application and at every change of a
  concept's owner. Record the approval in Decisions with the owner's words.
- Write "owner decision" (قرار صاحب المشروع) only with its source: the owner's quoted words
  and the date of the message. Anything the agent or the architect suggests is recorded as a
  proposal (اقتراح) until the owner approves it explicitly. Never turn a proposal into a
  decision by restating it.
- Ask the owner when a request is ambiguous; never narrow or reinterpret what the owner asked.

## Output

For each request: the rung chosen, why each earlier rung is not enough, the concepts touched
and their owners, the record features with reasons, the updated `docs/domain-model.md`, and
what needs the owner's approval. Then continue with idea-review for a new application or
workflow. After implementation, the domain-review skill reviews the change independently.
