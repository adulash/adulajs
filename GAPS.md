# AdulaJS gaps

Open capability gaps for people building systems with AdulaJS, as of 2.3.0. What exists is
in [docs/implementation-status.md](docs/implementation-status.md); what changed is in
[CHANGELOG.md](CHANGELOG.md). Report a new gap with the issue form in `.github/ISSUE_TEMPLATE`.

## Resource definition

* CSV import does not map multi-select or many-to-many fields; role rule conditions and
  aggregate filters refuse them; inline child rows and related rows are read without their
  many-to-many links.
* Inline child rows do not edit many-to-many links: the inline form omits a child's
  manyToMany fields and an inline payload's values for them are ignored, so the links are
  kept; edit the child record itself to change them.
* `adula:resource:migration` never changes a column type and does not update the search
  vector: those changes need a hand-written expand/contract migration.

* A unit that has history cannot be closed: deletion is refused while anything refers to it
  (records, profiles, `orgUnit` values), and there is no "closed" state that keeps the unit
  and its history but hides it from pickers and creation (ADR 057 §6).

## Lists and data

* Exports above 5000 rows are refused; there is no background export job yet.
* Restore follows the delete permission; there is no separate restore permission.
* Restore clears `deleted_at`: it refuses a deleted belongsTo parent and runs
  `beforeRestore`, but runs no validator or save hooks and does not re-check lookups or
  manyToMany links. The `restored` event reaches no followers, live updates or webhooks yet.
* A resource-defined bulk action resubmits the stored form values, so it fails on a row
  whose lookup became inactive or whose related record the user can no longer view.
* A shared saved view reaches every reader of the resource who may query its fields; it
  cannot be limited to roles or organization units, and publishing one needs update
  permission on the resource rather than a permission of its own (#147). The share option
  is still offered to users who may not publish, who then get a 403 message.
* A reader who may not view a related record sees «سجل غير متاح» instead of its title;
  there is no opt-in to show a parent's title alone to such readers (#148).
* Dashboards show counts, sums and grouped values as tiles and ranked bars; there are
  no time-series charts and no dashboard editor (dashboards are defined in code).
  Users show, hide and order code-defined widgets on their own overview (ADR 050); they
  cannot define new widgets.
* Profile pictures are PNG or still WebP of at most 512 pixels, re-encoded on upload
  (ADR 050). Every signed-in user may see every user's picture, and workflow history still
  shows names without pictures.

## Notifications, printing and files

* Notification channels are in-app, e-mail and one signed HTTP provider for SMS or
  WhatsApp (a company gateway in front of its vendor); there is no push channel and no
  bundled vendor integration.
* Print templates (ADR 048) are deployment-wide, not per organization unit, and have no
  visual designer: administrators write the structural markup and `{{ }}` placeholders.
  A printed document holds at most 1000 lines per group (longer ones are refused, not
  cut), and the only image is the embedded logo.
* Attachment preview covers images (png, jpg, gif, webp), PDF and plain text; office
  documents, SVG and HTML only download, and there are no thumbnails in lists (ADR 047).

## Workflows

* SLA deadlines count wall-clock hours: there is no business calendar (working days,
  holidays), and an overdue step escalates once (no escalation chain).
* Delegation covers workflow approvals only (not manual tasks), one hop. A user's own
  delegation stays on their organization path; delegations created before 2.3.0 to
  someone outside it are kept until they end or are revoked.
* My tasks counts cover the newest 1000 records with open items.
* Due dates and delegation days use one time zone per system (`timeZone`), not each
  user's zone.
* `WorkflowDefinition.machine` and the `xstate` dependency remain until the next major
  version (ADR 044).

## Workspace shell

* Modules declare no icon in the framework: the collapsed sidebar takes it from the
  project-owned `components/module_icons.ts` (a neutral shape when a module has no entry),
  and the top layout shows the module's name (ADR 049).
* The menu order and theme are per user, not per organization unit; there is no
  administrator default for either beyond the layout.
* Printed documents are always light; there is no dark print style.
* The shell still scrolls the window behind the fixed sidebar (#106, 2.3.0).

## Security and integration

* Two-factor authentication has had no written human ASVS review yet (ADR 027).
* Two-factor uses TOTP only: there are no WebAuthn/FIDO2 keys, no QR renderer (manual
  entry and the `otpauth://` link only) and no e-mail notice on two-factor changes.
* SSO covers OAuth/OIDC sign-in through GitHub, Google and Microsoft Entra ID; there is
  no SAML and no SCIM provisioning.
* The generated API client is TypeScript only; other languages use `/api/v1/openapi.json`.
* The built-in assistant (ADR 052) has no streaming, talks to one OpenAI-compatible
  provider (OpenRouter by default) and is not evaluated for answer quality. Its `core.ai`
  permission works only through a deployment-wide role: `ActorStore` drops non-resource
  rules from org-scoped role assignments.
* Encrypted cloud backups (ADR 051) are verified only against local fakes of Google Drive and
  Microsoft Graph; there is no restore from inside the application (recovery uses
  `backup:open` and the restore commands) and no remote retention.
* If the worker stops while a cloud backup runs, the unencrypted snapshot in its
  `storage/backups/work-*` folder stays until `recoverStale` and `pruneExpired` remove it after
  the run timeout (6 hours by default). The folder is 0700 inside the 0700 `storage/backups`, so
  no other user or the web root can read it, but it is not removed at worker start-up.
* Excel import (2.3.0, #161) reads the first sheet of an `.xlsx` file only; `.xls`,
  `.ods`, password-protected workbooks and formulas (other than their cached values) are
  not supported (docs/integration.md).

## Language and documentation

* Arabic is the base language; other languages are optional (docs/languages.md).
  English is bundled for the framework's own strings; the administration pages,
  record assignments, workflows, collaboration and CSV import are not in the catalog yet.
* No documentation site: the guides are Markdown pages in docs/ (Arabic set in docs/ar/).
* The Arabic set covers the documentation map, installation, initial setup, applications,
  resource definitions, languages, authentication and the tutorial; the other guides
  (business features, integration, operations, development, releasing) and the generated
  defineResource reference are in English only.
* Only `defineResource` has a generated reference; workflows, dashboards, list views and
  the other exports are described in the guides, not in generated reference pages.
