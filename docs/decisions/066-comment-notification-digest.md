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
   (`notifications.digest_key = 'comment.created:<resource>:<id>'`), a count (`digest_count`,
   1 by default) and the time of the latest comment (`digest_at`). While the follower's
   notification of that group is unread, a new comment updates it: the count grows, the body
   quotes the latest comment and `comment_id` names it. Once it is read, the next comment inserts a new notification.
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
   channel). A delivery withdrawn by a deletion (or expired) before it was sent is pending again
   when a new comment joins the group, so the follower still receives the group once. A channel
   delivery that a worker still leases (`lease_id` set and `next_attempt_at` in the future) is
   not made pending again, since the worker may be sending it and a free row would let a second
   worker send it too; a later comment after the lease ends does. When a deletion withdraws a
   delivery while the worker's call is in flight, the worker records it as sent, because it
   reached the recipient, so no later comment sends it again. E-mail of comment notifications
   stays off by default, as before.
5. **Edits and deletions.** The group's members are recorded as they join, in
   `notification_digest_comments` (notification, comment). A comment that did not reach the
   recipient is never a member: one written after they lost access to the record, while they
   followed at `mentions`, after they unfollowed, by themselves, or one that mentions them
   (that reaches them as a mention). Deleting the quoted (latest) comment points the
   notification at the latest live member of its group, quotes it and keeps the pending
   deliveries and the count, provided the recipient can still read the record (checked on the
   deletion's transaction). When no live member is left, or the recipient lost access, the
   notification takes the neutral note and loses its pending deliveries, as for any comment
   notification. Editing the quoted comment rewrites it with the neutral note and keeps the
   deliveries; an edited member quoted after a deletion is quoted by that note too. An earlier
   member is no longer quoted, so its deletion changes nothing. The count is the number of
   comments that joined the group; a deletion does not lower it.
6. **Time.** `digest_at` records when the latest comment joined; the notifications page shows
   it as the notification's time. The order stays by id, so the group keeps the position of its
   first unread comment: the page cursor (`u:<id>` / `r:<id>`) is defined over id order, and
   ordering by a changing time would need a new cursor format and an index over it.
7. **Migration.** `1770000000063_notification_digests` is additive: the columns
   `digest_key`, `digest_count` and `digest_at`, the partial unique index and the table
   `notification_digest_comments` (both keys cascade when the notification or the comment is
   deleted). Notifications written before it have no group key and are not grouped; the index
   ignores them, so existing unread duplicates do not block it.

## Consequences

- The bell's signal fires on insert only (ADR 034), so a comment that updates an unread
  notification shows no new toast; the unread count is unchanged.
- The notification shows the time of its latest comment but keeps the position of its first
  unread comment, since the list orders by id.
- Other templates may group later by passing a group key; only `comment.created` does now.
