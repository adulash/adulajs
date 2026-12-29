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
   channel). A new comment never makes a delivery pending again: one sent, failed, skipped
   (the channel was off) or expired stays as it is (`ON CONFLICT DO NOTHING`). A deletion does
   not withdraw a grouped notification's deliveries (§5), so none needs reviving. The e-mail
   worker reads the text under the notification's lock while it sends; the channel worker
   reads it again after renewing its lease, right before the call, so a comment deleted after
   the batch was claimed is not sent. A delivery that fails keeps its lease until its retry and
   sends the text current at that retry. E-mail of comment notifications stays off by default,
   as before.

   Withdrawing grouped deliveries and making them pending again on a later comment was tried
   first and rejected in review: a later comment did not revive a delivery whose worker lease
   was still set after a failed send, and a deletion that read the group without a lock could
   overwrite a concurrent comment. Keeping the deliveries and rewriting the text removes both.
5. **Edits and deletions.** The group's members are recorded as they join, in
   `notification_digest_comments` (notification, comment). A comment that did not reach the
   recipient is never a member: one written after they lost access to the record, while they
   followed at `mentions`, after they unfollowed, by themselves, or one that mentions them
   (that reaches them as a mention). Deleting the quoted (latest) comment points the
   notification at the latest live member of its group and quotes it, provided the recipient
   can still read the record (checked on the deletion's transaction). When no live member is
   left, or the recipient lost access, the notification takes the neutral note: deleting the
   only comment before it was sent sends «حُذف هذا التعليق.» once per channel. Either way a
   grouped notification keeps its deliveries and its count; only other comment notifications
   (a mention) lose their pending deliveries. Editing the quoted comment rewrites it with the
   neutral note and keeps the deliveries; an edited member quoted after a deletion is quoted by
   that note too. An earlier member is no longer quoted, so its deletion changes nothing. The
   count is the number of comments that joined the group; a deletion does not lower it.

   A deletion or an edit locks the grouped notifications quoting the comment, ordered by user
   and id as `comment()` updates them, before it reads the group's members. A concurrent
   comment waits for it and then quotes itself; a notification that a comment committed first
   has pointed at its own comment no longer quotes the deleted one and is left as it is. The
   one order keeps the two from deadlocking. The member a deletion re-quotes is read under
   `FOR SHARE`: a concurrent deletion or edit of that member cannot find the notification yet
   (it still names the comment being deleted), so it waits on the member's lock, then finds
   the notification quoting it and rewrites it. A member deleted while the lock was awaited is
   skipped for the one before it.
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
