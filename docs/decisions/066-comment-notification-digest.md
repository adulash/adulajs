# ADR 066 — Grouped comment notifications per record

Date: 2026-12-28. Status: accepted within the four-issues goal (#298); the owner's words:
«كل تعليق يرسل إشعارًا مستقلًا، والمطلوب جمع إشعارات السجل الواحد.» Amends the follower
notifications of ADR 063 (#126).

## Context

Each comment inserted one `comment.created` notification for every follower at level `all`,
with its own e-mail and channel deliveries. On a busy record a follower who had not opened it
found one entry per comment. The level `mentions` (#126) silences comments entirely; there was
nothing between every comment and none.

## Decision

1. **One unread notification per follower and record.** `comment.created` carries a group key
   (`notifications.digest_key = 'comment.created:<resource>:<id>'`) and a count
   (`digest_count`, 1 by default). While the follower's notification of that group is unread, a
   new comment updates it: the count grows, the body quotes the latest comment and
   `comment_id` names it. Once it is read, the next comment inserts a new notification.
2. **Concurrency.** A partial unique index `(user_id, digest_key) WHERE digest_key IS NOT NULL
   AND read_at IS NULL` allows one unread notification per group. The comment's transaction
   writes it with `INSERT ... ON CONFLICT ... DO UPDATE`, so two concurrent comments update one
   row rather than inserting two.
3. **Wording.** The default template's subject is `{{comments}} على {{resource}} {{record}}`.
   `{{comments}}` reads «تعليق جديد», «تعليقان جديدان», «3 تعليقات جديدة», «11 تعليقًا جديدًا»;
   `{{count}}` is the number. A single comment reads as before. A project that edited the
   template keeps its wording and may add either variable.
4. **Deliveries.** A grouped notification has at most one delivery per channel while it is
   unread. A pending e-mail or channel delivery stays one and sends the latest text, since both
   read the notification when they send. A delivery already sent is not repeated, and a pending
   channel delivery is not duplicated (`notification_deliveries` is unique per notification and
   channel). E-mail of comment notifications stays off by default, as before.
5. **Edits and deletions.** Editing or deleting the quoted (latest) comment rewrites the grouped
   notification with the neutral note and keeps its count; deleting it withdraws the pending
   deliveries, as for any comment notification. An earlier comment of the group is no longer
   quoted, so its deletion changes nothing.
6. **Migration.** `1770000000063_notification_digests` is additive. Notifications written
   before it have no group key and are not grouped; the index ignores them, so existing unread
   duplicates do not block it.

## Consequences

- The bell's signal fires on insert only (ADR 034), so a comment that updates an unread
  notification shows no new toast; the unread count is unchanged.
- The notification keeps its position and time of the first unread comment; the list orders by
  id.
- Other templates may group later by passing a group key; only `comment.created` does now.
