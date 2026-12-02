# Notification source linking

Goal: every notification leads to the place where the reader acts on it, and returning leads back to the notifications page.

## Current state (verified 2026-12-02)

- `notifications.resource` + `record_id` is the only target kind; `NotificationsAdmin.target()` builds `/resources/:resource/:id` at read time and drops it when the resource is no longer registered.
- Record targets exist for comments, record changes, assignments and workflow notifications.
- The decision (`WorkflowDecision`) and the complete/cancel buttons exist only on `/my-tasks`; the record dialog has neither. So `assignment.created`, `assignment.approval` and the `workflow.sla_*` notifications open a record where the reader cannot act.
- `/my-tasks` has no per-task URL and is paginated.
- No target: `workflow.delegated`, `import.finished`, `webhook.failed`, backup verification (`notify()`), setup test notification.
- Return path: the notifications page never calls `rememberListView`, and `listReturn()` only honours a stored href whose path equals the record's `backHref`. A modified click, a new tab or the e-mail link therefore closes the record into its resource list, not the notifications page.
- Only the title is a link. The bell toast "عرض" opens the list. The realtime signal already carries the notification id, but the BroadcastChannel relay sends the string `'notification'` and drops it.

## Review of the first draft

- Rejected: a free `link` path column. Stored paths break when routes move and cannot be checked at read time. Use a typed target resolved in code, like records.
- Rejected: `from=notifications` query parameter on every destination. Use the existing return mechanism (sessionStorage) extended to accept the notifications page.
- Added: task notifications need a task URL on `/my-tasks`, including tasks outside the first page or already closed.

## Best-practice review (2026-12-02)

- Data model: replace `assignment_id` + `link_kind`/`link_id` with one typed pair `link_kind` + `link_id` (`assignment`, `import`, `webhook`, `delegations`, `backups`, `setup`), resolved in code; `resource`/`record_id` stay for records. Assignments are never deleted in code, so no foreign key is needed; the resolver drops a link whose subject no longer exists.
- Return: the open route redirects with a fixed `return=notifications` value (an allow-listed token, never a URL, so no open redirect). This is the common `returnTo` pattern.
- E-mail: `notification_mail.ts` links straight to the record, so opening from mail does not mark the notification read and has no return. E-mail links go through `/notifications/:id/open` (sign-in first, then redirect).
- Stale subject: the notification row shows the current task state (for example «تم البت فيها») when its task is closed, so the reader does not open a task that no longer needs action.
- Accessibility: the whole row is one link (stretched link) and the «تعيين كمقروء» button stays outside it; no nested interactive elements.

## Plan

1. Additive migration: `assignment_id` (FK to assignments, on delete set null, like `comment_id`) plus `link_kind` text + `link_id` bigint for page targets. `NotificationsAdmin.target()` resolves, in order: assignment -> `/my-tasks?task=<id>`; page kind -> its route (`import` -> `/imports/:id`, `webhook` -> admin webhooks, `delegations` -> `/account/delegations`, `backups` -> `/admin/backups`, `setup` -> `/admin/setup`); record -> as today. Unknown kind -> null. Mail builds the absolute URL from the same resolver.
2. Producers: assignments and workflow SLA notifications pass the assignment id (record kept as fallback); the five untargeted producers pass their page kind.
3. `/my-tasks?task=<id>`: the server returns that task even when it is not on the first page or is closed, selects the right tab, scrolls to the row and highlights it. A task already closed or reassigned shows its state instead of action buttons.
   Owner decision (2026-12-02): every notification that asks for a decision or an action (`assignment.created`, `assignment.approval`, `workflow.sla_*`) opens the task on `/my-tasks`; informational ones (`assignment.done`, `assignment.cancelled`, comments, record changes) open the record.
4. Notifications page: the whole row opens its source and marks it read. Records keep opening in a dialog over the list. Return to `/notifications` is decided by the server: every open goes through `/notifications/:id/open`, which hands the destination a return target, so the record's close control and the task page's back link lead to `/notifications` in all cases (plain click, Ctrl click, new tab, e-mail link). Browser back also returns.
   A floating panel from the bell does not fix the return path (a new tab or the e-mail link has no panel to return to); it stays an optional later addition beside the page.
5. Bell toast "عرض" opens `/notifications/:id/open`; the relay forwards the id.
6. Pages authorize as today; a reader who lost access sees the forbidden page, the same as records.
7. Tests: package tests for each resolver kind and producer, functional test for `open` redirects, browser test for open -> act on task -> back to the list, and the e-mail link. CHANGELOG Unreleased entry, docs/business-features.md.
8. Branch `feat/<issue>-notification-source-links` with a gap issue from the template.
