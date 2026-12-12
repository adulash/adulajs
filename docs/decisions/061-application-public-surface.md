# ADR 061 — Application public surface

Date: 2026-12-11. Status: proposed under the owner-approved plan «تطبيقات متكاملة وليست
جزرًا» (item 2.3, #236). Two choices below are the implementing agent's proposals,
awaiting the owner's approval (rule 21): the new lint rule instead of widening the old one,
and the warning severity of the doctor finding.

## Context

The owner's goal is a system of integrated applications, each new one building on the
existing ones. An application could not declare what it offers the others. The channels
were `belongsTo`, events and reading another application's tables directly. The trial
project showed the result: a parent application that gave its children only helpers, and
children that read its tables in raw queries, sixteen lines in one file. The lint rule
`no-cross-module-controller` refused controller imports only, and nothing noticed a raw query
on another application's table.

## Decision

* **One file per application.** `app/modules/<app>/public.ts` declares what the application
  offers the others: values to read ("the manager of this person"), checks, small
  read models. It is ordinary TypeScript; AdulaJS adds no runtime registry for it, because
  a definition-level registry would need a second loader and would not stop imports anyway.
  Each export states whether it reads as a user (it takes the actor and reads through
  `ResourceService` or `accessibleBy`) or as the system (for a listener or module service
  after its own authorization), like `systemSave`.
* **Lint.** The new rule `adula/no-cross-module-import` refuses any import of another module
  (static, re-export or dynamic; alias `#modules/<app>/…`, `#tests/fixtures/modules/<app>/…`
  or relative) unless it resolves to that module's `public.ts`. Imports inside the module,
  and code outside modules such as `start/modules.ts`, are not affected. New systems enable
  it through the generated ESLint configuration. `no-cross-module-controller` is unchanged:
  widening it would fail the lint of existing systems that import other modules' services in
  a minor release (proposal).
* **Doctor.** `adula:doctor` reports `modules.boundaries`. It maps every table of the
  registry (resource tables and many-to-many join tables) to its owner module. It then scans
  each module's code, migrations excepted, for query-builder calls naming another module's
  table (`trx('orders')`, `db.from('orders as o')`, `.join('orders')`) and for SQL text reading
  or writing it (`from orders`, `join "orders"`). It also reports an import of another module's
  `public.ts` that `dependsOn` does not declare, which keeps rule 5's dependency direction.
  The scan is a heuristic over source text, and module review covers what it misses. The
  finding is a warning, not a failure, so an existing system is not failed by a minor
  upgrade; `module-review` blocks such reads from merging (item 1.5) (proposal).
* **Catalog.** `capabilities.md` names the extension point, and `adula:capabilities` lists each
  registered module's public exports. That activates the review item of 1.5 that waited for
  declared application interfaces.
* **Scaffold.** `adula:app` writes an empty `public.ts` with the convention in its comment.
* **Consumer.** The reference fixture `tasks` read `orders` raw in its submission listener; it
  now calls `submittedOrder` from `orders/public.ts`, and a reference test runs the doctor scan
  over the acceptance modules.

## Consequences

* An owner application can change its tables while keeping its `public.ts` stable.
* Core tables (`users`, `org_units`, roles) are not module-owned and are not reported; reading
  people and units goes through the services the catalog lists, and through the role-holders
  service of item 2.2 when it exists.
* The scan cannot see a table name built at runtime or a query in a package outside the
  module; such code is a review finding.
