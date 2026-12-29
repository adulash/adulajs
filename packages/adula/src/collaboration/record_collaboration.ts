import type { Knex } from 'knex'
import { subject } from '@casl/ability'
import type { Actor, AdulaAbility } from '../auth/ability.js'
import type { ResourceService } from '../admin/resource_service.js'
import type { JsonValue, RecordData, RecordFeature, Resource } from '../resource/types.js'
import { featuresOf, hasFeature } from '../resource/features.js'
import type { DomainEvent, Listener } from '../events/outbox.js'
import { jsonValue } from '../admin/contracts.js'
import { AdulaError, assertFeature } from '../admin/errors.js'
import { tagKey, tagName } from './tag_key.js'

/** The record features the collaboration panel serves (ADR 063). */
const COLLABORATION_FEATURES: readonly RecordFeature[] = ['comments', 'follow', 'tags', 'history']
import {
  insertTemplatedNotification,
  MessageTemplates,
  notifyWithTemplate,
} from '../core/message_templates.js'
import {
  commentNotifications,
  DELETED_COMMENT_BODY,
  DELETED_COMMENT_TITLE,
  withdrawNotificationDelivery,
} from '../database/schema.js'
import type { FOLLOWER_LEVELS } from '../database/schema.js'
import { escapeLike } from '../core/like.js'
import { canView, recordNameFor, resourceLabel, type ActorLoader } from './shared.js'
import { avatarUrlFor, avatarVersionColumn } from '../core/user_avatars.js'
import { signInEnabledSql } from '../core/sign_in.js'

export type { ActorLoader } from './shared.js'

export type CommentEntry = {
  id: number
  body: string
  authorId: number
  authorName: string | null
  /** The author's versioned picture URL, or null without one (ADR 050). */
  authorAvatarUrl?: string | null
  mentions: { id: number; name: string }[]
  createdAt: string
  editedAt: string | null
  own: boolean
}
export type FieldChangeEntry = {
  id: number
  field: string
  before: JsonValue
  after: JsonValue
  actorId?: number | null
  actorName: string | null
  /** The actor's versioned picture URL, or null without one (ADR 050). */
  actorAvatarUrl?: string | null
  createdAt: string
}
/**
 * How much of a followed record's activity reaches a follower (#126): `all` hears every
 * comment and change, `mentions` only comments that mention them, `none` is an explicit
 * unfollow that the user's own comment respects.
 */
export type FollowLevel = (typeof FOLLOWER_LEVELS)[number]
/**
 * A page of a record's comments (#123), oldest first. `nextCursor` reads the older comments
 * through `comments(…, { before: nextCursor })`; it is null on the oldest page.
 */
export type CommentPage = { data: CommentEntry[]; nextCursor: string | null }
export type RecordCollaborationState = {
  comments: CommentEntry[]
  hasMoreComments: boolean
  /** Reads the comments older than `comments` through `comments()`; null without any (#123). */
  commentsCursor?: string | null
  tags: string[]
  /** True at level `all` or `mentions`. */
  following: boolean
  /** Users following at level `all` or `mentions`. */
  followers: number
  /** The viewer's own level, or null when they never followed the record (#126). */
  followLevel?: FollowLevel | null
  changes: FieldChangeEntry[]
  canComment: boolean
  canTag: boolean
  /**
   * The panel features the resource offers (ADR 063): comments, follow, tags and history.
   * The parts of a feature it does not offer are empty.
   */
  features: RecordFeature[]
}
export type MentionCandidate = {
  id: number
  name: string
  /**
   * Up to two role names and two unit names, «مدير · المالية», so two colleagues with
   * the same name can be told apart (#124). Only roles and units within the actor's
   * organization scope are named; null when none is.
   */
  detail?: string | null
}

const BODY_LIMIT = 5000
/** Comments read per page by state() and, at most, by comments() (#123). */
const COMMENT_PAGE = 50
const MENTION_LIMIT = 20
/** Mention candidates returned by default and, with `limit`, at most (#124). */
const CANDIDATE_PAGE = 10
const CANDIDATE_LIMIT = 25
/** Role names and unit names a candidate's detail shows, each. */
const DETAIL_NAMES = 2
const TAG_LIMIT = 20
/**
 * A tag as shown (tagName): letters, digits, spaces, `_` and `-`. Marks are allowed so
 * harakat typed with a tag never refuse it; tagName drops the Arabic ones (#121).
 */
const TAG_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _-]{0,59}$/u
/** Input before normalization: room for harakat on every letter of a 60-letter tag. */
const TAG_INPUT_LIMIT = 240
/** Neutral excerpts that replace a comment's text in its notifications. */
const DELETED_EXCERPT = DELETED_COMMENT_BODY
const EDITED_EXCERPT = 'عُدّل هذا التعليق؛ افتح السجل لقراءته.'

/** Minimum permission level of a field for the current resource definition. */
function fieldLevel(resource: Resource, key: string) {
  return Math.max(
    resource.fields[key]?.permissionLevel ?? 0,
    resource.hidden?.includes(key) ? 1 : 0
  )
}
function readableField(
  resource: Resource,
  record: RecordData,
  ability: AdulaAbility,
  actor: Actor,
  key: string
) {
  const serialized = resource.serialize ?? [...resource.list, ...resource.show]
  return (
    key in resource.fields &&
    serialized.includes(key) &&
    actor.permissionLevel >= fieldLevel(resource, key) &&
    ability.can('view', subject(resource.name, record), key)
  )
}

/**
 * Collaboration around a record: comments with mentions, followers, tags and the
 * per-field change history. Every read and write re-authorizes the record itself
 * through ResourceService, so these features can never widen record access.
 */
export class RecordCollaboration {
  constructor(
    private db: Knex,
    private resources: ResourceService,
    private actors: ActorLoader
  ) {}

  async state(name: string, id: number, actor: Actor): Promise<RecordCollaborationState> {
    const { resource, record, ability } = await this.resources.access(name, id, actor)
    // Only the features the resource offers are read (ADR 063); the panel needs one of them.
    const offered = (feature: RecordFeature) => hasFeature(resource, feature)
    if (!COLLABORATION_FEATURES.some(offered)) assertFeature(resource, 'comments')
    const page = offered('comments')
      ? await this.readComments(name, id, actor, COMMENT_PAGE)
      : { data: [], nextCursor: null }
    const tags = offered('tags') ? await this.tags(name, id) : []
    const follow = offered('follow')
      ? await this.db('followers')
          .where({ resource: name, record_id: id })
          .select(
            this.db.raw(`count(*) filter (where level <> 'none')::int as count`),
            this.db.raw('max(level) filter (where user_id = ?) as own', [actor.id])
          )
          .first()
      : undefined
    return {
      comments: page.data,
      hasMoreComments: page.nextCursor !== null,
      commentsCursor: page.nextCursor,
      tags,
      following: Boolean(follow?.own) && follow?.own !== 'none',
      followers: Number(follow?.count ?? 0),
      followLevel: follow?.own ? (String(follow.own) as FollowLevel) : null,
      changes: offered('history')
        ? await this.readChanges(resource, record, ability, actor, id)
        : [],
      canComment: offered('comments'),
      canTag:
        offered('tags') &&
        resource.actions.includes('update') &&
        (await this.resources.permits(name, id, actor, 'update')),
      features: featuresOf(resource).filter((feature) => COLLABORATION_FEATURES.includes(feature)),
    }
  }

  /**
   * A page of the record's comments older than `options.before` (#123), with the same access
   * and feature checks as state(). `limit` is 1 to 50 (default 50); a malformed `before` is
   * refused with 422 E_CURSOR.
   */
  async comments(
    name: string,
    id: number,
    actor: Actor,
    options: { before?: number | string | null; limit?: number | string | null } = {}
  ): Promise<CommentPage> {
    const { resource } = await this.resources.access(name, id, actor)
    assertFeature(resource, 'comments')
    let before: number | undefined
    if (options.before !== undefined && options.before !== null && options.before !== '') {
      before = Number(options.before)
      if (!/^\d{1,15}$/.test(String(options.before)) || before < 1)
        throw new AdulaError(422, 'E_CURSOR', 'مؤشر الصفحة غير صالح')
    }
    const requested = Math.trunc(Number(options.limit ?? COMMENT_PAGE))
    const limit = Number.isFinite(requested)
      ? Math.min(COMMENT_PAGE, Math.max(1, requested))
      : COMMENT_PAGE
    return this.readComments(name, id, actor, limit, before)
  }

  /** The latest `limit` live comments before `before`, presented oldest first. */
  private async readComments(
    name: string,
    id: number,
    actor: Actor,
    limit: number,
    before?: number
  ): Promise<CommentPage> {
    const query = this.db('comments as c')
      .leftJoin('users as u', 'u.id', 'c.author_id')
      .where({ 'c.resource': name, 'c.record_id': id })
      .whereNull('c.deleted_at')
      .orderBy('c.id', 'desc')
      .limit(limit + 1)
      .select('c.*', 'u.full_name as author_name', avatarVersionColumn(this.db, 'c.author_id'))
    if (before !== undefined) query.where('c.id', '<', before)
    const rows = await query
    const page = rows.slice(0, limit)
    const mentions = page.length
      ? await this.db('comment_mentions as m')
          .join('users as u', 'u.id', 'm.user_id')
          .whereIn(
            'm.comment_id',
            page.map((row) => row.id)
          )
          .select('m.comment_id', 'u.id', 'u.full_name')
      : []
    return {
      data: [...page].reverse().map((row) => ({
        id: Number(row.id),
        body: String(row.body),
        authorId: Number(row.author_id),
        authorName: row.author_name ? String(row.author_name) : null,
        authorAvatarUrl: avatarUrlFor(row.author_id, row.avatar_version),
        mentions: mentions
          .filter((mention) => Number(mention.comment_id) === Number(row.id))
          .map((mention) => ({ id: Number(mention.id), name: String(mention.full_name ?? '') })),
        createdAt: new Date(row.created_at).toISOString(),
        editedAt: row.edited_at ? new Date(row.edited_at).toISOString() : null,
        own: Number(row.author_id) === actor.id,
      })),
      nextCursor: rows.length > limit ? String(page[page.length - 1].id) : null,
    }
  }

  private async readChanges(
    resource: Resource,
    record: RecordData,
    ability: AdulaAbility,
    actor: Actor,
    id: number
  ): Promise<FieldChangeEntry[]> {
    const rows = await this.db('field_changes as f')
      .join('activities as a', 'a.id', 'f.activity_id')
      .leftJoin('users as u', 'u.id', 'a.actor_id')
      .where({ 'f.resource': resource.name, 'f.record_id': id })
      .orderBy('f.id', 'desc')
      .limit(200)
      .select(
        'f.*',
        'a.created_at',
        'a.actor_id',
        'u.full_name as actor_name',
        avatarVersionColumn(this.db, 'a.actor_id')
      )
    // Values are filtered per viewer: a private field's history is as private as the field.
    return rows
      .filter((row) => readableField(resource, record, ability, actor, String(row.field)))
      .slice(0, 100)
      .map((row) => ({
        id: Number(row.id),
        field: String(row.field),
        before: jsonValue(row.before),
        after: jsonValue(row.after),
        actorId: row.actor_id === null ? null : Number(row.actor_id),
        actorName: row.actor_name ? String(row.actor_name) : null,
        actorAvatarUrl: avatarUrlFor(row.actor_id, row.avatar_version),
        createdAt: new Date(row.created_at).toISOString(),
      }))
  }

  async comment(
    name: string,
    id: number,
    actor: Actor,
    /**
     * `follow` (#126): absent follows the record at `all` unless the author follows it already
     * or unfollowed it (an explicit unfollow is kept); true follows at `all` again after an
     * unfollow, keeping a `mentions` level; false leaves the author's following as it is.
     */
    input: { body: unknown; mentions?: unknown; follow?: unknown }
  ): Promise<CommentEntry> {
    const { resource: offering } = await this.resources.access(name, id, actor)
    assertFeature(offering, 'comments')
    const body = typeof input.body === 'string' ? input.body.trim() : ''
    if (!body || body.length > BODY_LIMIT)
      throw new AdulaError(422, 'E_COMMENT_BODY', 'نص التعليق مطلوب ولا يتجاوز 5000 حرف')
    const follow = input.follow ?? undefined
    if (follow !== undefined && typeof follow !== 'boolean')
      throw new AdulaError(422, 'E_FOLLOW', 'قيمة المتابعة غير صالحة')
    const mentioned = await this.mentionable(name, id, actor, this.userIds(input.mentions))
    // Followers are checked before the transaction, as mentions are: a check made while the
    // transaction holds a connection would wait for a second one, and enough simultaneous
    // comments would exhaust the pool. The transaction keeps only those still following.
    const readers: number[] = []
    // A resource without `follow` (ADR 063) keeps no followers and notifies none.
    const following = hasFeature(offering, 'follow')
    const candidates = !following
      ? []
      : await this.db('followers')
          // Only followers of all activity hear of comments; `mentions` hear their mentions.
          .where({ resource: name, record_id: id, level: 'all' })
          .whereNot('user_id', actor.id)
          .whereNotIn('user_id', mentioned.length ? mentioned : [0])
          .pluck('user_id')
    for (const userId of candidates)
      if (await this.canView(name, id, Number(userId))) readers.push(Number(userId))
    return this.db.transaction(async (trx) => {
      const [row] = await trx('comments')
        .insert({ resource: name, record_id: id, author_id: actor.id, body })
        .returning('*')
      const commentId = Number(row.id)
      if (mentioned.length)
        await trx('comment_mentions').insert(
          mentioned.map((userId) => ({ comment_id: row.id, user_id: userId }))
        )
      if (following && follow === undefined)
        await trx('followers')
          .insert({ resource: name, record_id: id, user_id: actor.id })
          .onConflict(['resource', 'record_id', 'user_id'])
          .ignore()
      else if (following && follow)
        await trx.raw(
          `INSERT INTO followers (resource, record_id, user_id) VALUES (?, ?, ?)
           ON CONFLICT (resource, record_id, user_id)
           DO UPDATE SET level = 'all' WHERE followers.level = 'none'`,
          [name, id, actor.id]
        )
      const author = await trx('users as u')
        .where('u.id', actor.id)
        .first('u.full_name', avatarVersionColumn(trx, 'u.id'))
      const authorName = author?.full_name ? String(author.full_name) : `مستخدم #${actor.id}`
      const label = this.label(name)
      const variables = { author: authorName, resource: label, id, excerpt: body.slice(0, 200) }
      // Each recipient reads the record's title under their own access, on this transaction.
      for (const userId of mentioned)
        await insertTemplatedNotification(
          trx,
          userId,
          'comment.mentioned',
          { ...variables, record: await this.recordName(name, id, userId, trx) },
          undefined,
          { resource: name, recordId: id },
          { commentId }
        )
      const followers = readers.length
        ? await trx('followers')
            .where({ resource: name, record_id: id, level: 'all' })
            .whereIn('user_id', readers)
            .orderBy('user_id')
            .pluck('user_id')
        : []
      // One unread notification per follower and record: a new comment updates it (#298).
      for (const userId of followers)
        await insertTemplatedNotification(
          trx,
          Number(userId),
          'comment.created',
          { ...variables, record: await this.recordName(name, id, Number(userId), trx) },
          undefined,
          { resource: name, recordId: id },
          { commentId, digest: `comment.created:${name}:${id}` }
        )
      const names = mentioned.length
        ? await trx('users').whereIn('id', mentioned).select('id', 'full_name')
        : []
      return {
        id: Number(row.id),
        body,
        authorId: actor.id,
        authorName: author?.full_name ? String(author.full_name) : null,
        authorAvatarUrl: avatarUrlFor(actor.id, author?.avatar_version),
        mentions: names.map((user) => ({
          id: Number(user.id),
          name: String(user.full_name ?? ''),
        })),
        createdAt: new Date(row.created_at).toISOString(),
        editedAt: null,
        own: true,
      }
    })
  }

  /**
   * Authors edit or remove their own comments while they can still read the record.
   * `options.mentions`, when given, replaces the comment's mentions with the same checks as
   * `comment()`; only users it newly mentions receive `comment.mentioned` (#125). Without it
   * the mentions stay as they are.
   */
  async editComment(
    name: string,
    id: number,
    comment: unknown,
    actor: Actor,
    body: unknown,
    options: { mentions?: unknown } = {}
  ) {
    const { resource: offering } = await this.resources.access(name, id, actor)
    assertFeature(offering, 'comments')
    const commentId = this.commentId(comment)
    const text = typeof body === 'string' ? body.trim() : ''
    if (!text || text.length > BODY_LIMIT)
      throw new AdulaError(422, 'E_COMMENT_BODY', 'نص التعليق مطلوب ولا يتجاوز 5000 حرف')
    const replacing = options.mentions !== undefined
    const requested = replacing ? this.userIds(options.mentions) : []
    // Access is checked before the transaction, as in comment(), so no check waits for a second
    // connection while the transaction holds one. Users the comment already mentions were
    // checked when they were added and keep their mention.
    let checked: number[] = []
    if (replacing) {
      const own = await this.db('comments')
        .where({ id: commentId, resource: name, record_id: id, author_id: actor.id })
        .whereNull('deleted_at')
        .first('id')
      if (!own) throw new AdulaError(404, 'E_COMMENT_NOT_FOUND', 'التعليق غير موجود')
      const rows = await this.db('comment_mentions').where('comment_id', commentId).pluck('user_id')
      const current = new Set(rows.map(Number))
      checked = await this.mentionable(
        name,
        id,
        actor,
        requested.filter((userId) => !current.has(userId))
      )
    }
    const wanted = requested.filter((userId) => userId !== actor.id)
    await this.db.transaction(async (trx) => {
      // Read before the body changes: notifications written before 2.3.0 match by text.
      const { notifications } = await this.lockQuoting(
        trx,
        await this.ownComment(trx, name, id, commentId, actor),
        commentId
      )
      await trx('comments').where('id', commentId).update({ body: text, edited_at: trx.fn.now() })
      // The earlier excerpt is replaced by a neutral note rather than the new text, which
      // would reach recipients who may since have lost access to the record.
      await this.rewriteNotifications(trx, name, id, actor, notifications, EDITED_EXCERPT)
      if (!replacing) return
      // Read under the comment's lock, so two edits of one comment cannot both add a user.
      const rows = await trx('comment_mentions').where('comment_id', commentId).pluck('user_id')
      const current = rows.map(Number)
      const removed = current.filter((userId) => !wanted.includes(userId))
      if (removed.length) {
        await trx('comment_mentions')
          .where('comment_id', commentId)
          .whereIn('user_id', removed)
          .del()
        // A user no longer mentioned is not sent the mention: its pending e-mail and channel
        // deliveries stop, as on deletion. The in-app notice keeps the neutral excerpt.
        await withdrawNotificationDelivery(
          trx,
          notifications
            .filter((row) => row.key === 'comment.mentioned' && removed.includes(row.userId))
            .map((row) => row.id)
        )
      }
      const added = wanted.filter((userId) => !current.includes(userId))
      // A user removed by a concurrent edit after the check above is checked again here,
      // on this transaction's own connection.
      for (const userId of added)
        if (!checked.includes(userId) && !(await this.canView(name, id, userId, trx)))
          throw new AdulaError(
            422,
            'E_MENTION',
            'لا يمكن الإشارة إلى مستخدم لا يملك صلاحية عرض السجل'
          )
      if (!added.length) return
      await trx('comment_mentions').insert(
        added.map((userId) => ({ comment_id: commentId, user_id: userId }))
      )
      const author = await trx('users').where('id', actor.id).first('full_name')
      const variables = {
        author: author?.full_name ? String(author.full_name) : `مستخدم #${actor.id}`,
        resource: this.label(name),
        id,
        excerpt: text.slice(0, 200),
      }
      // Carrying the comment id lets a later edit or deletion withdraw these too.
      for (const userId of added)
        await insertTemplatedNotification(
          trx,
          userId,
          'comment.mentioned',
          { ...variables, record: await this.recordName(name, id, userId, trx) },
          undefined,
          { resource: name, recordId: id },
          { commentId }
        )
    })
  }

  /**
   * Deleting a comment also withdraws its text from the notifications that quoted it and
   * stops their pending e-mail and channel deliveries. Messages already delivered by e-mail
   * or another channel cannot be recalled. A grouped notification (#298) keeps its deliveries
   * instead: it quotes the latest live comment of its group that the recipient may still
   * read, or the neutral note, and its e-mail and channel deliveries send that text.
   */
  async deleteComment(name: string, id: number, comment: unknown, actor: Actor) {
    const { resource: offering } = await this.resources.access(name, id, actor)
    assertFeature(offering, 'comments')
    const commentId = this.commentId(comment)
    await this.db.transaction(async (trx) => {
      const { notifications, grouped } = await this.lockQuoting(
        trx,
        await this.ownComment(trx, name, id, commentId, actor),
        commentId
      )
      await trx('comments').where('id', commentId).update({ deleted_at: trx.fn.now() })
      const kept = await this.requoteDigests(trx, name, id, grouped)
      await this.rewriteNotifications(
        trx,
        name,
        id,
        actor,
        notifications.filter((row) => !kept.has(row.id)),
        DELETED_EXCERPT
      )
      // Withdrawing a grouped delivery and making it pending again on a later comment raced
      // with the channel worker; it now sends whatever text the notification holds.
      await withdrawNotificationDelivery(
        trx,
        notifications.filter((row) => !grouped.has(row.id)).map((row) => row.id)
      )
    })
  }

  /**
   * Locks the grouped notifications (#298) among `notifications` in the order comment()
   * updates them (user, then id), so a deletion or an edit and a concurrent comment wait for
   * each other instead of deadlocking. Read after the lock, a grouped notification that a
   * concurrent comment has since pointed at its own comment no longer quotes this one and is
   * left out. Returns the notifications still quoting the comment and, by id, the grouped
   * ones among them with their recipient and count.
   */
  private async lockQuoting(
    trx: Knex.Transaction,
    notifications: { id: number; key: string; userId: number }[],
    commentId: number
  ) {
    const grouped = new Map<number, { userId: number; count: number }>()
    if (!notifications.length) return { notifications, grouped }
    const rows = await trx('notifications')
      .whereIn(
        'id',
        notifications.map((row) => row.id)
      )
      .whereNotNull('digest_key')
      .orderBy('user_id')
      .orderBy('id')
      .forUpdate()
      .select('id', 'user_id', 'comment_id', 'digest_count')
    const moved = new Set<number>()
    for (const row of rows)
      if (Number(row.comment_id) === commentId)
        grouped.set(Number(row.id), {
          userId: Number(row.user_id),
          count: Number(row.digest_count),
        })
      else moved.add(Number(row.id))
    return { notifications: notifications.filter((row) => !moved.has(row.id)), grouped }
  }

  /**
   * Points each grouped notification of `grouped` at the latest live comment that joined its
   * group (notification_digest_comments), while the recipient can still read the record. A
   * comment written after the recipient lost access or stopped following never joined, so it
   * is never quoted. Returns the ids it re-pointed; a group with no live member left, or whose
   * recipient can no longer read the record, is not among them and takes the neutral note.
   * The caller holds the notifications' locks (lockQuoting).
   */
  private async requoteDigests(
    trx: Knex.Transaction,
    name: string,
    id: number,
    grouped: Map<number, { userId: number; count: number }>
  ) {
    const kept = new Set<number>()
    const templates = new MessageTemplates(trx)
    for (const [notificationId, { userId, count }] of grouped) {
      const latest = await this.latestMember(trx, name, id, notificationId)
      if (!latest) continue
      // Checked on this transaction's own connection, as editComment() does.
      if (!(await this.canView(name, id, userId, trx))) continue
      const message = await templates.render(
        'comment.created',
        {
          author: latest.full_name ? String(latest.full_name) : `مستخدم #${latest.author_id}`,
          resource: this.label(name),
          id,
          // An edited comment is quoted by the neutral note, as editComment() leaves it.
          excerpt: latest.edited_at ? EDITED_EXCERPT : String(latest.body).slice(0, 200),
          record: await this.recordName(name, id, userId, trx),
          count,
        },
        trx
      )
      await trx('notifications')
        .where('id', notificationId)
        .update({ title: message.subject, body: message.body, comment_id: latest.id })
      kept.add(notificationId)
    }
    return kept
  }

  /**
   * The latest live comment of a group (#298), share-locked so it stays as read until this
   * transaction commits. Without the lock, a concurrent deletion or edit of that comment
   * would not find this notification (it still quotes the comment being deleted) and the
   * comment's text would be written after it was deleted or edited. The lock makes such a
   * deletion or edit wait; it then finds the notification quoting its comment and rewrites
   * it. A member deleted while this one waited for its lock is skipped for the one before it.
   */
  private async latestMember(
    trx: Knex.Transaction,
    name: string,
    id: number,
    notificationId: number
  ) {
    const skipped: number[] = []
    for (;;) {
      const query = trx('comments as c')
        .join('notification_digest_comments as g', (join) =>
          join.on('g.comment_id', 'c.id').andOnVal('g.notification_id', notificationId)
        )
        .where({ 'c.resource': name, 'c.record_id': id })
        .whereNull('c.deleted_at')
      if (skipped.length) query.whereNotIn('c.id', skipped)
      const candidate = await query.orderBy('c.id', 'desc').first('c.id')
      if (!candidate) return null
      // Read again under the lock: a deletion or an edit committed while it waited shows here.
      const locked = await trx('comments as c')
        .leftJoin('users as u', 'u.id', 'c.author_id')
        .where('c.id', candidate.id)
        .forShare('c')
        .first('c.id', 'c.body', 'c.edited_at', 'c.deleted_at', 'c.author_id', 'u.full_name')
      if (locked && !locked.deleted_at) return locked
      skipped.push(Number(candidate.id))
    }
  }

  /** Locks the actor's own live comment and returns the notifications quoting it. */
  private async ownComment(
    trx: Knex.Transaction,
    name: string,
    id: number,
    commentId: number,
    actor: Actor
  ) {
    const row = await trx('comments')
      .where({ id: commentId, resource: name, record_id: id, author_id: actor.id })
      .whereNull('deleted_at')
      .forUpdate()
      .first('id')
    if (!row) throw new AdulaError(404, 'E_COMMENT_NOT_FOUND', 'التعليق غير موجود')
    return commentNotifications(trx, commentId)
  }

  /**
   * Re-renders comment notifications with a neutral excerpt in place of the comment text.
   * Each recipient's notifications are rendered with the record named under that
   * recipient's current access, so the title survives an edit or a deletion (#120).
   */
  private async rewriteNotifications(
    trx: Knex.Transaction,
    name: string,
    id: number,
    actor: Actor,
    notifications: { id: number; key: string; userId: number }[],
    excerpt: string
  ) {
    if (!notifications.length) return
    const author = await trx('users').where('id', actor.id).first('full_name')
    const variables = {
      author: author?.full_name ? String(author.full_name) : `مستخدم #${actor.id}`,
      resource: this.label(name),
      id,
      excerpt,
    }
    const templates = new MessageTemplates(trx)
    // A grouped notification (#298) keeps its count of new comments.
    const stored = await trx('notifications')
      .whereIn(
        'id',
        notifications.map((row) => row.id)
      )
      .select('id', 'digest_count')
    const counts = new Map(stored.map((row) => [Number(row.id), Number(row.digest_count ?? 1)]))
    for (const userId of new Set(notifications.map((row) => row.userId))) {
      const own = notifications.filter((row) => row.userId === userId)
      const record = await this.recordName(name, id, userId, trx)
      const groups = new Map<string, { key: string; count: number; ids: number[] }>()
      for (const row of own) {
        const count = counts.get(row.id) ?? 1
        const group = groups.get(`${row.key}:${count}`) ?? { key: row.key, count, ids: [] }
        group.ids.push(row.id)
        groups.set(`${row.key}:${count}`, group)
      }
      for (const { key, count, ids } of groups.values()) {
        let text = { title: DELETED_COMMENT_TITLE, body: excerpt }
        try {
          const message = await templates.render(key, { ...variables, record, count }, trx)
          text = { title: message.subject, body: message.body }
        } catch {
          // An unknown key keeps the constant neutral text.
        }
        await trx('notifications').whereIn('id', ids).update(text)
      }
    }
  }

  /**
   * Follows the record at a level (#126): true is `all`, `mentions` hears only comments that
   * mention the user. False keeps the row at `none`, an explicit unfollow that the user's own
   * later comment respects.
   */
  async follow(
    name: string,
    id: number,
    actor: Actor,
    following: boolean | Exclude<FollowLevel, 'none'>
  ) {
    const { resource: offering } = await this.resources.access(name, id, actor)
    assertFeature(offering, 'follow')
    const level: FollowLevel = following === true ? 'all' : following === false ? 'none' : following
    if (!['all', 'mentions', 'none'].includes(level))
      throw new AdulaError(422, 'E_FOLLOW', 'قيمة المتابعة غير صالحة')
    await this.db('followers')
      .insert({ resource: name, record_id: id, user_id: actor.id, level })
      .onConflict(['resource', 'record_id', 'user_id'])
      .merge({ level })
  }

  /** Replaces the record's tags. Tagging changes how a record is found, so it needs update. */
  async setTags(name: string, id: number, actor: Actor, input: unknown) {
    const { resource } = await this.resources.access(name, id, actor)
    assertFeature(resource, 'tags')
    if (!resource.actions.includes('update'))
      throw new AdulaError(403, 'E_FORBIDDEN', 'ليس لديك صلاحية لهذا الإجراء')
    await this.resources.access(name, id, actor, 'update')
    if (!Array.isArray(input) || input.length > TAG_LIMIT)
      throw new AdulaError(422, 'E_TAGS', 'الوسوم قائمة لا تتجاوز 20 وسماً')
    // One tag per key (tagKey): «Case A» and «case a», or «إدارة» and «ادارة», are one tag,
    // shown in the spelling typed first.
    const byKey = new Map<string, string>()
    for (const tag of input) {
      const value = typeof tag === 'string' && tag.length <= TAG_INPUT_LIMIT ? tagName(tag) : ''
      if (!TAG_PATTERN.test(value))
        throw new AdulaError(422, 'E_TAGS', 'الوسم حروف وأرقام ومسافات فقط ولا يتجاوز 60 حرفاً')
      const key = tagKey(value)
      if (!byKey.has(key)) byKey.set(key, value)
    }
    const keys = [...byKey.keys()].sort()
    await this.db.transaction(async (trx) => {
      // Saves of one record's tags run one at a time, so the last save wins instead of the
      // second insert failing on rows the first one added. Keys are inserted in sorted
      // order, so saves on different records cannot deadlock on new tags. A key that
      // exists keeps its first spelling.
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
        `adula.tags:${name}:${id}`,
      ])
      if (keys.length)
        await trx('tags')
          .insert(keys.map((key) => ({ name: byKey.get(key), key })))
          .onConflict('key')
          .ignore()
      const ids = keys.length ? await trx('tags').whereIn('key', keys).pluck('id') : []
      await trx('taggables').where({ resource: name, record_id: id }).del()
      if (ids.length)
        await trx('taggables').insert(
          ids.map((tagId) => ({ tag_id: tagId, resource: name, record_id: id }))
        )
    })
    return this.tags(name, id)
  }

  async tags(name: string, id: number) {
    const names = await this.db('taggables as t')
      .join('tags', 'tags.id', 't.tag_id')
      .where({ 't.resource': name, 't.record_id': id })
      .orderBy('tags.name')
      .pluck('tags.name')
    return names.map(String)
  }

  /**
   * Tag vocabulary used on records of a resource that the actor may view: a tag found only
   * on records outside the actor's scope or rules, or on deleted records, is not suggested.
   */
  async tagOptions(name: string, actor: Actor) {
    this.resources.describe(name, actor)
    return this.resources.tagNames(name, actor, 200)
  }

  /**
   * Active users that may read the record, for the mention and assignee pickers: ten by
   * default, `options.limit` up to 25 (#124). Each carries a `detail` naming their roles
   * and units within the actor's organization scope.
   */
  async mentionCandidates(
    name: string,
    id: number,
    actor: Actor,
    search = '',
    options: { limit?: number | string | null } = {}
  ): Promise<MentionCandidate[]> {
    const { resource: offering } = await this.resources.access(name, id, actor)
    assertFeature(offering, 'comments')
    const term = String(search).trim().slice(0, 60)
    const requested =
      options.limit === undefined || options.limit === null || options.limit === ''
        ? CANDIDATE_PAGE
        : Math.trunc(Number(options.limit))
    const limit = Number.isFinite(requested)
      ? Math.min(CANDIDATE_LIMIT, Math.max(1, requested))
      : CANDIDATE_PAGE
    const result: MentionCandidate[] = []
    // Readers are filtered per user, so page through candidates until enough readers
    // are found; a bounded scan keeps a large directory from turning into a sweep.
    const page = 100
    for (let offset = 0; result.length < limit && offset < 2000; offset += page) {
      const query = this.db('users')
        .whereNot('id', actor.id)
        .whereNull('disabled_at')
        .whereRaw(signInEnabledSql('users'))
        .orderBy([{ column: 'full_name' }, { column: 'id' }])
        .offset(offset)
        .limit(page)
        .select('id', 'full_name')
      // Names match by substring; e-mail only by exact (case-insensitive) equality so
      // the picker cannot be used to enumerate addresses prefix by prefix.
      if (term)
        query.where((where) =>
          where
            .whereILike('full_name', `%${escapeLike(term)}%`)
            .orWhereRaw('lower(email) = lower(?)', [term])
        )
      const users = await query
      for (const user of users) {
        if (result.length >= limit) break
        if (await this.canView(name, id, Number(user.id)))
          result.push({ id: Number(user.id), name: String(user.full_name ?? `#${user.id}`) })
      }
      if (users.length < page) break
    }
    const details = await this.candidateDetails(
      result.map((user) => user.id),
      actor
    )
    return result.map((user) => ({ ...user, detail: details.get(user.id) ?? null }))
  }

  /**
   * «roles · units» for each user, at most two of each by name (#124). A unit is named
   * only within the actor's organization scope (its units, their ancestors and their
   * descendants: the units its own pickers and records already name), and a role only
   * when deployment-wide or held at such a unit, so the detail reveals nothing about
   * the rest of the organization.
   */
  private async candidateDetails(ids: number[], actor: Actor) {
    const details = new Map<number, string>()
    if (!ids.length) return details
    const inScope = (column: string) => (scope: Knex.QueryBuilder) => {
      if (!actor.orgPaths.length) scope.whereRaw('FALSE')
      for (const own of actor.orgPaths)
        scope.orWhereRaw(`${column} <@ ?::ltree`, [own]).orWhereRaw(`${column} @> ?::ltree`, [own])
    }
    const [roles, units] = await Promise.all([
      this.db('user_roles as ur')
        .join('roles as r', 'r.id', 'ur.role_id')
        .leftJoin('org_units as o', 'o.id', 'ur.org_unit_id')
        .whereIn('ur.user_id', ids)
        .where((where) => where.whereNull('ur.org_unit_id').orWhere(inScope('o.path')))
        .orderBy([{ column: 'r.name' }, { column: 'r.id' }])
        .select('ur.user_id', 'r.name'),
      this.db('user_org_units as m')
        .join('org_units as o', 'o.id', 'm.org_unit_id')
        .whereIn('m.user_id', ids)
        .where(inScope('o.path'))
        .orderBy([{ column: 'o.name' }, { column: 'o.id' }])
        .select('m.user_id', 'o.name'),
    ])
    const names = (rows: { user_id: unknown; name: unknown }[], userId: number) => [
      ...new Set(
        rows.filter((row) => Number(row.user_id) === userId).map((row) => String(row.name))
      ),
    ]
    for (const userId of ids) {
      const parts = [names(roles, userId), names(units, userId)]
        .map((list) => list.slice(0, DETAIL_NAMES).join('، '))
        .filter(Boolean)
      if (parts.length) details.set(userId, parts.join(' · '))
    }
    return details
  }

  /**
   * Listener factory: followers hear about updates and document transitions of the
   * records they follow, but only while they can still read the record.
   */
  followerListener(module: string, resource: string, event: string): Listener {
    return {
      ...followerKey(module, resource, event),
      handle: async (domainEvent: DomainEvent, trx: Knex.Transaction) => {
        const id = Number(domainEvent.payload.id)
        const actorId = Number(domainEvent.payload.actorId)
        // Record changes reach followers of all activity only (#126).
        const followers = await trx('followers')
          .where({ resource, record_id: id, level: 'all' })
          .whereNot('user_id', actorId)
          .pluck('user_id')
        const verbs: Record<string, string> = {
          updated: 'تم تعديل',
          submitted: 'تم اعتماد',
          cancelled: 'تم إلغاء',
          deleted: 'تم حذف',
        }
        for (const userId of followers) {
          // Checked on the event's transaction: it already holds a connection.
          if (event !== 'deleted' && !(await this.canView(resource, id, Number(userId), trx)))
            continue
          // A deleted record has no title left to read: it is named by its id.
          const record =
            event === 'deleted'
              ? `#${id}`
              : await this.recordName(resource, id, Number(userId), trx)
          await notifyWithTemplate(
            trx,
            Number(userId),
            'record.changed',
            { change: verbs[event] ?? 'تحديث', resource: this.label(resource), id, record },
            undefined,
            // A deleted record has no page to open.
            event === 'deleted' ? null : { resource, recordId: id }
          )
        }
      },
    }
  }

  private label(name: string) {
    return resourceLabel(this.resources, name)
  }

  /** Pass the caller's transaction as `db` when one is held, so no second connection is taken. */
  private canView(name: string, id: number, userId: number, db: Knex = this.db) {
    return canView(db, this.resources, this.actors, name, id, userId)
  }

  /** How `userId` names the record («title» or #id), read on `db` (the caller's transaction). */
  private recordName(name: string, id: number, userId: number, db: Knex) {
    return recordNameFor(this.resources, this.actors, name, id, userId, db)
  }

  /**
   * The users of `requested` the actor may mention: everyone but the actor. Mentioning someone
   * who cannot read the record would leak it through the notification, so that refuses all.
   * Runs before any transaction (see comment()).
   */
  private async mentionable(name: string, id: number, actor: Actor, requested: number[]) {
    const mentioned: number[] = []
    for (const userId of requested) {
      if (userId === actor.id) continue
      if (await this.canView(name, id, userId)) mentioned.push(userId)
      else
        throw new AdulaError(
          422,
          'E_MENTION',
          'لا يمكن الإشارة إلى مستخدم لا يملك صلاحية عرض السجل'
        )
    }
    return mentioned
  }

  /** Parsed after the record is authorized, so malformed ids never bypass the 403. */
  private commentId(value: unknown) {
    const id = Number(value)
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new AdulaError(404, 'E_COMMENT_NOT_FOUND', 'التعليق غير موجود')
    return id
  }

  private userIds(value: unknown) {
    if (value === undefined || value === null) return []
    if (!Array.isArray(value) || value.length > MENTION_LIMIT)
      throw new AdulaError(422, 'E_MENTION', 'الإشارات قائمة لا تتجاوز 20 مستخدماً')
    return [
      ...new Set(
        value.map((entry) => {
          const id = Number(entry)
          if (!Number.isSafeInteger(id) || id <= 0)
            throw new AdulaError(422, 'E_MENTION', 'معرّف المستخدم غير صالح')
          return id
        })
      ),
    ]
  }
}

/** The listener name and domain event of a follower notification. */
function followerKey(module: string, resource: string, event: string) {
  return {
    name: `adula.followers.${module}.${resource}.${event}`,
    event: `${module}.${resource}.${event}`,
  }
}

/** Follower notifications for every registered resource's update and document events. */
export function followerListeners(
  registry: { all(): Resource[]; owner(name: string): string },
  collaboration: () => RecordCollaboration
): Listener[] {
  return registry.all().flatMap((resource) =>
    ['updated', 'submitted', 'cancelled', 'deleted'].map((event) => {
      const module = registry.owner(resource.name)
      return {
        ...followerKey(module, resource.name, event),
        // A resource without `follow` notifies nobody (ADR 063); the listener stays registered.
        handle: async (domainEvent: DomainEvent, trx: Knex.Transaction) => {
          if (!hasFeature(resource, 'follow')) return
          await collaboration()
            .followerListener(module, resource.name, event)
            .handle(domainEvent, trx)
        },
      }
    })
  )
}
