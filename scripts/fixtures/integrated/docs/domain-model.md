# Domain model

This file belongs to the project. The domain architect
(`.agents/skills/adula-domain-architect/SKILL.md`) writes it, and the owner approves it before
the first application and at every change of a concept's owner. `node ace adula:doctor` fails
when a registered resource is missing from Resources, or when a concept does not have exactly
one owner resource.

Status: approved by the owner for «الموظفين», «التشغيل» and «الإجازات» (2026-12-15).

## Concepts

| Concept                                                | Owner application | Owner resource | Read by   | Notes                                                              |
| ------------------------------------------------------ | ----------------- | -------------- | --------- | ------------------------------------------------------------------ |
| Person (name, e-mail, sign-in)                         | core              | `users`        | employees | ADR 058: one row per human; sign-in may stay off                   |
| Organization unit (root, region, facility, department) | core              | `org_units`    | employees | Types declared by `employees` (ADR 057 §1)                         |
| Employee job data                                      | employees         | `employees`    | employees | A person profile (ADR 058 §7), the facility is an `orgUnit` field  |
| Leave                                                  | employees         | `leaves`       | employees | Links its employee only; facility read through `employee.facility` |

## Resources

| Resource    | Application | Concept           | Record features                                                                            | Rung and reason                                                                                                                                                                                |
| ----------- | ----------- | ----------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `employees` | employees   | Employee job data | `history`: job title and facility changes are audited; `export`: HR lists leave the system | 5: a new system holds no job data (rung 1), job data may not go into core `users` and no application exists to own a field or page (rungs 2 to 4)                                              |
| `leaves`    | employees   | Leave             | `history`: a request's changes and approval are audited; `export`: payroll sheets          | 4: a leave is a dated record of its own, not a value of the employee (rungs 1 and 2) nor a page (rung 3); it belongs to the application that owns the employee, so no new application (rung 5) |

## Application interfaces

| Application | Offers                                                                            | Used by                     |
| ----------- | --------------------------------------------------------------------------------- | --------------------------- |
| employees   | The `employees` record (belongsTo target), its `facility` for relation conditions | `leaves` (same application) |

## Planned pages and applications

| Planned | Application | Concept | Status |
| ------- | ----------- | ------- | ------ |

## Pages

| Page                              | Application | Rung and reason                                                                                                                                                                          |
| --------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| «التشغيل» `/employees/operations` | employees   | 1 and 3: shows employees by facility and stores nothing; no concept to own, so neither a resource (4) nor an application (5). «في إجازة» is computed from approved leaves covering today |
| «الإجازات» in the employee dialog | employees   | 1: related records of `leaves.employee` (ADR 060), nothing stored on the employee                                                                                                        |

## Roles

| Role                              | Assigned at | Grants                                                                                                                | Reason                                                               |
| --------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `hr_manager` «مدير شؤون الموظفين» | system      | employees and leaves: view, create, update                                                                            | maintains job data and every leave                                   |
| `regional_manager` «مدير المنطقة» | a region    | view employees (`facility`) and leaves (`employee.facility`) of its units with `$role.unit`; `core.org_units: create` | the grandparent rule (ADR 057 §5): adds units under its facilities   |
| `facility_manager` «مدير المنشأة» | a facility  | view employees of its facility; view, create, update its employees' leaves (`{ 'employee.facility': '$role.unit' }`)  | no structure action: the parent's manager never adds a unit under it |

## Decisions

| Date       | Decision or proposal                                                                                                                                                                                    | Source                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 2026-12-15 | «الموظفين» is a new application (rung 5) with the model above                                                                                                                                           | Owner: «أعتمد الاثنين» (2026-12-15)                                                              |
| 2026-12-15 | `'$role.unit'` operand for the facility manager's rules (ADR 064)                                                                                                                                       | Owner: «أعتمد الاثنين» (2026-12-15)                                                              |
| 2026-12-15 | The meaning of «التشغيل» is the architect's                                                                                                                                                             | Owner: «اسأل المعماري» and «حقيقة لا اعرف هذا الشيء اسأل من كتب الخطة او المعاماري» (2026-12-15) |
| 2026-12-15 | «التشغيل» is a page of «الموظفين» (rungs 1 and 3), not an application                                                                                                                                   | Architect, under the owner's delegation above                                                    |
| 2026-12-15 | The acceptance criterion «روابط مختصرة بين التطبيقات» does not apply: the system has one application, so `links` has no target. Shortcuts stay at record level (related records in the employee dialog) | Architect                                                                                        |
| 2026-12-15 | «الإجازات» is a resource of «الموظفين» (rung 4) with the fields, features and roles above                                                                                                               | Owner: «أعتمد» (2026-12-15)                                                                      |
