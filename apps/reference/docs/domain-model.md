# Domain model

This file belongs to the project. The domain architect
(`.agents/skills/adula-domain-architect/SKILL.md`) writes it, and the owner approves it before
the first application and at every change of a concept's owner. `node ace adula:doctor` fails
when a registered resource is missing from Resources, or when a concept does not have exactly
one owner resource.

Status: the reference system's normal runtime registers no application. Its applications are
acceptance consumers that tests register (ADR 017), and this model describes them. Each one
exists to prove an AdulaJS capability, which the Rung and reason column names.

## Concepts

| Concept | Owner application | Owner resource | Read by | Notes |
|---|---|---|---|---|
| Person (الشخص) | core | `users` | orders, leave_requests | Inspectors and leave applicants are `user` fields, never copies. |
| Organization unit (الوحدة) | core | `org_units` | every scoped resource, leave_requests | Scope, and the leave's facility as an `orgUnit` field; no application stores a unit's name or type. |
| Customer (العميل) | customers | `customers` | orders | Central: one customer list for every unit. |
| Order (الطلب) | orders | `orders` | tasks | Submittable document with the order_approval workflow. |
| Order line (بند الطلب) | orders | `order_lines` | orders | Inline rows of an order. |
| Order receipt (إيصال الطلب) | orders | `order_receipts` | — | Logged once, never edited. |
| Order delivery (تسليم الطلب) | orders | `order_deliveries` | — | Takes its unit from the order. |
| Order inspection (تفتيش الطلب) | orders | `order_inspections` | — | Assigned to a user of the unit. |
| Order document (مستند الطلب) | orders | `order_documents` | — | Up to three ordered files. |
| Task (المهمة) | tasks | `tasks` | — | Follow-up work on an order. |
| Leave request (طلب الإجازة) | leave_requests | `leave_requests` | — | The tutorial application (docs/tutorial-leave-requests.md). |
| Supplier (المورد) | suppliers | `suppliers` | supplier_evaluations, supplier_visits | — |
| Supply category (فئة التوريد) | suppliers | `supply_categories` | suppliers, supplier_visits | Many-to-many with suppliers. |
| Supplier evaluation (تقييم المورد) | suppliers | `supplier_evaluations` | — | Takes its unit from the supplier. |
| Supplier visit (زيارة المورد) | suppliers | `supplier_visits` | — | Takes its unit from the supplier, else the supply category, else the root (#132). |
| Employee file (ملف الموظف) | staff | `staff_files` | staff_leaves | Scoped to the employee's unit; managers see the files under their unit (owner, 2026-12-13). |
| Employee leave (إجازة الموظف) | staff | `staff_leaves` | — | Seen across units; shows the employee's job title as a related column, never a copy (ADR 062). |
| Facility profile (ملف المنشأة) | organization | `facility_profiles` | — | The organization application's facts about a facility unit (ADR 057 §2); the unit's name, type and code stay in `org_units`. |
| Job profile (الملف الوظيفي) | staff | `staff_profiles` | — | The staff application's job data about a person (ADR 058 §7); the person's name, e-mail and sign-in stay in core. |

## Resources

Record features: "Defaults" means the resource declares no `features` and shows every record
feature. A resource that declares `features` (ADR 063) names each one with its reason.

| Resource | Application | Concept | Record features | Rung and reason |
|---|---|---|---|---|
| `customers` | customers | Customer | Defaults | 5: the first application of the acceptance system, a central (`scoped: false`) list. |
| `orders` | orders | Order | Defaults | 5: a submittable document with its own workflow and roles; the customer is referenced with `belongsTo`. |
| `order_lines` | orders | Order line | Defaults | 4: inline `hasMany` rows of an order; a field cannot hold several lines. |
| `order_receipts` | orders | Order receipt | Defaults | 4: proves a narrow, Arabic-only, never-edited resource with an image or PDF scan. |
| `order_deliveries` | orders | Order delivery | Defaults | 4: proves `scope.from`; a field of the order cannot hold several deliveries. |
| `order_inspections` | orders | Order inspection | Defaults | 4: proves `user` fields and `$actor.id` role conditions. |
| `order_documents` | orders | Order document | Defaults | 4: proves multiple attachments and preview (ADR 047). |
| `tasks` | tasks | Task | Defaults | 5: proves a dependent application (`dependsOn: orders`) that references the order. |
| `leave_requests` | leave_requests | Leave request | `comments`: the manager and the applicant settle a request in writing; `history`: shows who changed the dates or the status; `activity`: the request's trail for the applicant; `savedViews`: managers keep views such as pending requests per facility; `export`: payroll receives the approved leaves. No tags, follow, assignments (the manager decides on the request itself), print or import (requests are entered one by one). | 5: the end-to-end example scaffolded by `adula:app`; the applicant is a `user` field. |
| `supply_categories` | suppliers | Supply category | Defaults | 4: the target of a `manyToMany` field; a lookup cannot carry its own records and rules. |
| `suppliers` | suppliers | Supplier | Defaults | 5: proves the 2.2 field types (ADR 045). |
| `supplier_evaluations` | suppliers | Supplier evaluation | Defaults | 4: dated evaluations of a supplier with `scope.from`; a field of the supplier would keep only the latest. |
| `supplier_visits` | suppliers | Supplier visit | Defaults | 4: proves optional scope parents (`scope.or`, `fallback: 'root'`, #132); a visit may concern a supplier, a category or neither, and several visits per supplier cannot be a field. |
| `staff_files` | staff | Employee file | Defaults | 5: scoped employee records, the target of related columns (ADR 062). |
| `staff_leaves` | staff | Employee leave | Defaults | 4: a central leave list whose `employee.jobTitle` column follows the employee's own visibility; a copied title would drift and bypass it. |
| `facility_profiles` | organization | Facility profile | Defaults | 4: a unit profile (`orgUnitProfile`, ADR 057 §2); one record per facility, never a column added to `org_units`. |
| `staff_profiles` | staff | Job profile | Defaults | 4: a person profile (`personProfile`, ADR 058 §7); one record per person, never a copy of the person's name or e-mail. |

## Application interfaces

| Application | Offers | Used by |
|---|---|---|
| customers | `customers` as a `belongsTo` target | orders |
| orders | `orders` as a `belongsTo` target; events `orders.orders.*` | tasks, workflow listeners |
| core | `users` for `user` fields; `org_units` for scope and `orgUnit` fields | every application |

## Planned pages and applications

None. The reference system adds applications only as acceptance consumers of new AdulaJS
capabilities.

| Planned | Application | Concept | Status |
|---|---|---|---|

## Decisions

| Date | Decision or proposal | Source |
|---|---|---|
| 2026-12-08 | Proposal: this model records the acceptance applications as they are; it adds no concept and changes no owner. | Domain architect, issue #214 |
