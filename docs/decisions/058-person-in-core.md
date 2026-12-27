# ADR 058 — The person in core: sign-in is a property a person may or may not have

Date: 2026-12-08. Status: accepted by the owner on 2026-12-09 («أعتمدها كلها», covering every
architect decision listed in PR #219). Issue #218. Amends ADR 022 (invitations may activate an existing person) and
touches ADR 042 (single sign-on) and ADR 044 (task recipients). Companion: ADR 057.

## Context

The owner's decision, verbatim (plan "تطبيقات متكاملة وليست جزرًا", section ٦, item ٢,
2026-12-08): «كل شخص له إمكانية دخول تُفعَّل أو لا». So the core user row is the person's
row, and sign-in is a property of it that the administrator activates or stops.

Today (measured on `main` at fe373c37):

* The project owns `users`; AdulaJS expects `id`, `email`, `full_name` and `disabled_at`
  (`src/core/users.ts:30`). The starter's migration makes `email` and `password`
  `NOT NULL` (`apps/reference/database/migrations/1761885935168_create_users_table.ts`);
  `users_email_identity` adds a unique index on `lower(email)`.
* `disabled_at` is the only switch: a disabled user keeps their rows, cannot sign in, is
  left out of administrators (`administration_guard.ts`), workflow recipients
  (`workflows/engine.ts:1108`), delegations and notification channels.
* An invitation (ADR 022) creates a new account at acceptance and never modifies an
  existing one.

A person who belongs to units, holds roles and appears in `user` fields without ever
signing in cannot exist, so a trial system built a parallel people table beside `users`
(`org_staff_profiles`), with the drift ADR 057 describes for units.

## Decision

### 1. Two independent facts

* `disabled_at` keeps its meaning: the person is inactive in the organization (left,
  suspended). Unchanged behaviour everywhere.
* New `sign_in_enabled boolean NOT NULL DEFAULT true`: whether this person has sign-in.

The person's state, as the administration screens show it in Arabic:

| State | `disabled_at` | `sign_in_enabled` | Pending invitation for the person |
|---|---|---|---|
| «الدخول مفعّل» | null | true | — |
| «بلا دخول» | null | false | none |
| «مدعو» | null | false | yes |
| «معطّل» | set | any | — |

`canSignIn(user) = user.disabled_at === null && user.sign_in_enabled`, exported from
`adula` so the framework and the project's controllers share one predicate.

**Architect's decision:** a boolean with a default, not a timestamp. Existing rows become
"sign-in enabled" without a data rewrite (PostgreSQL stores the default in the catalog), and
the activity log already records who changed it and when.

### 2. Optional e-mail and password until sign-in is activated

* The starter migration drops `NOT NULL` from `users.email` and `users.password`. A row
  check keeps the old guarantee where it matters:
  `CHECK (NOT sign_in_enabled OR (email IS NOT NULL AND password IS NOT NULL))`.
  Accounts created by single sign-on already carry an unguessable random password
  (`apps/reference/app/services/social_accounts.ts:166`), so every existing row satisfies it.
* An e-mail, when given, stays unique case-insensitively (the existing index; NULLs never
  collide) and is not verified until an invitation is accepted.
* `UsersAdmin.createPerson(actorId, { fullName, email? })` inserts a person with
  `sign_in_enabled = false`, logs `person_created`, and returns the id. It needs the new
  `core.users: create` permission, granted deployment-wide only (as invitations are in
  ADR 022). Memberships and roles are then assigned with the existing calls.

### 3. Persons without sign-in take part like anyone

They belong to units, hold roles (at units or deployment-wide), and are chosen in `user`
fields and pickers, as the owner decided. They differ only where acting is required:

* **Architect's decision:** workflow task recipients, record assignments, mention
  suggestions and notification delivery skip a person who cannot sign in, exactly as they
  skip a disabled user today, and escalation behaves as when no recipient exists. Reason:
  a task given to someone who can never open it blocks the workflow silently. The public
  role-holder service of plan item 2.2 returns every holder and accepts
  `{ canSignIn: true }` to keep only those who can act; ADR 044's `{ manager: roleKey }`
  uses that option.
* They are never administrators: `administrators()` requires `canSignIn`, so the last-admin
  guard counts only people who can sign in.

### 4. Activation through the invitation (amends ADR 022)

The owner placed activation on the existing invitation flow.

* `user_invitations` gains `user_id integer NULL REFERENCES users ON DELETE CASCADE`
  (additive kit migration). `UserInvitations.invite(actorId, { userId, email }, send)`
  invites an existing person; the e-mail defaults to the person's stored one and may be
  corrected by the inviter. The same 24-hour single-use token, digest storage, cooldown,
  locks and audit apply.
* Acceptance with `user_id` updates that person instead of inserting a user, in one
  transaction: it re-checks that the person exists, is not disabled and still has
  `sign_in_enabled = false`, that no other user holds the e-mail, then sets `email`,
  `password`, `email_verified_at` and `sign_in_enabled = true` and logs
  `sign_in_activated`. Any failed check makes the token invalid (the existing neutral
  message). An invitation without `user_id` still creates a new account, unchanged.
* This narrows ADR 022's "existing accounts are never modified by this flow" to: only the
  person the invitation names, only while their sign-in is not active.
* **Architect's decision:** every activation goes through an invitation, the first one and
  any later one after a stop, so a person always proves the e-mail and sets a fresh
  password; the administrator never types or sees a password.

### 5. Stopping sign-in

`UsersAdmin.stopSignIn(actorId, userId)` sets `sign_in_enabled = false`, ends the person's
sessions, remember-me tokens, API tokens and pending invitations through the same host
hook the disable action uses, and logs `sign_in_stopped`. It needs the permission that
disabling needs today, refuses the actor's own row (`E_SELF_SIGN_IN`) and runs inside
`administrationGuard`, so the last administrator cannot be stopped. The person stays
active in units, roles and records.

### 6. Every sign-in path refuses a person who cannot sign in

Each path that checks `disabled_at` today checks `canSignIn` instead:

* password sign-in: the same neutral failure as a wrong password (no state disclosure);
* password reset: no token is issued and the response stays the neutral "if the address
  exists" message;
* single sign-on (ADR 042): an identity whose e-mail matches a person without sign-in is
  refused with «لم يُفعَّل دخولك بعد. اطلب من المسؤول دعوة.»; it is never linked, and no
  new account is created for that e-mail (the e-mail is taken). An already linked social
  account of a stopped person is refused the same way;
* session and API-token authentication on each request, MCP, and the realtime stream;
* impersonation: refused for a person who cannot sign in (there is nothing of theirs to
  see, and it must not become a way to act as them);
* two-factor setup and recovery: unreachable without a session.

Consequence for single sign-on with automatic account creation: a person stored without an
e-mail cannot be matched, so a first SSO sign-in by the same human creates a second user.
The administration screen warns when automatic creation is on and persons without e-mail
exist; the remedy is storing the e-mail, then inviting.

### 7. Each application's person profile

Applications add a person's job data the way ADR 057 adds unit data:

```ts
defineResource({
  name: 'staff_profiles',
  label: { ar: 'الملف الوظيفي' },
  personProfile: true,
  fields: { specialty: { type: 'lookup', group: 'specialties' }, licenseNo: { type: 'text' } },
})
```

* `personProfile` adds a required `person` field (`user` type), fixed after create
  (`422 E_PROFILE_PERSON_FIXED`), with a partial unique index on it over live rows: one
  profile per person per application.
* The registry refuses a person-profile field whose key, case-insensitively, is `name`,
  `fullName`, `email`, `password`, `phone` or `disabledAt` (`E_PROFILE_IDENTITY_FIELD`).
  A different concept takes a different key.
* The person page shows one tab per readable profile, as the unit page does.
* What several applications share follows the owner's criterion from ADR 057
  («هل هذه المعلومة يمكن تداولها وتشاركها مع تطبيقات موارد أخرى»): a core column AdulaJS adds
  when every system needs it, or a field in the profile of the application that owns
  people, offered through its public interface. No application builds a parallel people
  table; the agent rule of ADR 057 §8 gains "nor a person's name, e-mail or sign-in".

### 8. Migration for project-owned `users` tables

The project owns `users`, so the change ships as a starter migration that existing
projects copy when they upgrade (the documented way since 2.0), plus a kit migration for
`user_invitations.user_id`:

1. `ALTER TABLE users ADD COLUMN sign_in_enabled boolean NOT NULL DEFAULT true`: every
   existing user keeps sign-in.
2. Report rows that would violate the check, then `ALTER COLUMN email DROP NOT NULL`,
   `ALTER COLUMN password DROP NOT NULL` and add the check.
3. No row is rewritten; `down` throws (expand/contract, as the other users migrations).

Until a project runs it, AdulaJS behaves as today: the framework detects the missing column
once at boot, treats every user as sign-in enabled, and `createPerson` refuses with
`E_PERSON_MIGRATION`, naming the migration. `adula:doctor` adds `users.person`: warn while
the column is missing or `email`/`password` are still required.

`UserSummary.email` becomes `string | null` and `UserSummary` gains
`signIn: 'enabled' | 'none' | 'invited' | 'disabled'`. Values stay non-null in every
existing project until it creates a person, but the type widens; the implementation pull
request runs `pnpm check:api`, and if the report calls it breaking the release decision goes
to the owner under docs/releasing.md rather than being taken in the pull request.

## Tests that prove each rule

PostgreSQL tests on the dedicated test database and browser tests for the screens:

* A person created without e-mail or password joins a unit, holds a role at a unit and is
  chosen in a `user` field; the role-holder service returns them, and excludes them with
  `{ canSignIn: true }`.
* Password sign-in, password reset, SSO by matching e-mail, an existing session, an API
  token, MCP and impersonation each refuse a person without sign-in, with the neutral
  messages above, and accept them after activation.
* Invitation for a person: acceptance updates that row (no second user), sets
  `email_verified_at` and `sign_in_enabled`; refused when the person was disabled, already
  activated or the e-mail was taken meanwhile; an invitation without `user_id` still
  creates a new account.
* Stop sign-in ends sessions and tokens, keeps memberships and roles, refuses self and the
  last administrator; re-activation needs a new invitation.
* A workflow step whose only role holder cannot sign in escalates as with no holder; no
  notification is delivered to such a person.
* The check constraint refuses `sign_in_enabled = true` without e-mail; the migration on a
  copy of the starter database keeps every user signed-in-able and rewrites no row.
* Person profiles: second live profile `409`; person change on update refused; identity
  field keys refused at boot.
* Doctor `users.person` passes and warns on fixture schemas; the genuine upgrade test runs
  the old starter schema without the migration and everything behaves as before.

## Implementation pull requests

Additive, each alone in `main` with a CHANGELOG Unreleased entry, minor releases (subject to
the `check:api` note of §8):

1. **Sign-in state**: starter and kit migrations, `canSignIn`, every sign-in path of §6,
   administrators, workflow and notification recipients, doctor `users.person`.
2. **Persons and activation**: `createPerson`, `stopSignIn`, invitations with `user_id`,
   the users screens (add a person, state badge, «تفعيل الدخول» and «إيقاف الدخول» dialogs),
   docs in English and Arabic.
3. **Person profiles**: `personProfile`, the person page tabs, registry refusals; after
   ADR 057's unit profiles, which it mirrors.

## Consequences

* One row per human across all applications; no parallel people tables.
* `disabled_at` keeps one meaning; "never signs in" is no longer faked by disabling.
* Every sign-in path gains one predicate; missing one is a security bug, so the tests list
  each path explicitly.
* An SSO system with automatic account creation must store e-mails for persons it wants
  to match later.

## Implementation notes (2026-12-27)

Differences between the text above and the implementation (PRs #255 to #279), recorded after
an audit against the code. They change no decision.

* **`UserSummary.email` stays `string`** (§8), not `string | null`: a person stored without
  an e-mail reads as `''` (`src/core/users.ts`, the summary type and `hydrate`). The type
  did not widen, so the `check:api` question of §8 did not arise. `UserSummary` gained
  `signIn?: 'enabled' | 'none' | 'invited' | 'disabled'`, optional so code that builds a
  summary itself keeps compiling; `UsersAdmin` always sets it.
* **The missing `sign_in_enabled` column is detected per query, not once at boot** (§8).
  Every query that filters or reads sign-in uses `signInEnabledSql(alias)`
  (`src/core/sign_in.ts`), which reads the column through `to_jsonb(row)` and treats its
  absence as `true`; `canSignIn` treats a missing property the same way. `createPerson`
  checks `information_schema` on each call and refuses with `E_PERSON_MIGRATION` until the
  migration has run. A project therefore starts honouring the column as soon as the
  migration runs, without a restart.
* **Tests** for §3 and §4/§6 that the list above names: a workflow step whose only role
  holder cannot sign in behaves as with no holder (`packages/adula/tests/workflow_sign_in.spec.ts`:
  SLA notify to `{ manager }`, SLA reassign to `{ role }`, an approval step addressed to a
  role, and a notify step), and a person refused at password sign-in signs in with the
  password set on accepting the invitation (`apps/reference/tests/functional/persons.spec.ts`).
