import type { Knex } from 'knex'
import { AdulaError } from '../admin/errors.js'
import { pageLimit } from './activity.js'
import type { ResourceRegistry } from '../resource/registry.js'
import type { NotificationLinkKind } from '../services/settings.js'

export type NotificationTaskState = 'open' | 'done' | 'cancelled'

export type Notification = {
  id: number
  title: string
  body: string
  readAt: string | null
  createdAt: string
  /**
   * The record the notification is about, while its resource is still registered.
   * The record page authorizes the reader when the link is opened.
   */
  target: { resource: string; recordId: number; href: string } | null
  /**
   * The page where the reader acts on the notification (a task to decide, an import,
   * a webhook), when it names one that still exists. Opening the notification prefers it
   * to the record. `state` is the task's current state for `assignment` links.
   */
  link?: { kind: NotificationLinkKind; href: string; state?: NotificationTaskState } | null
  /** Where opening the notification leads: the link, else the record; null for neither. */
  href?: string | null
}
export type NotificationPage = { data: Notification[]; nextCursor: string | null; unread: number }

/** The page a link kind opens; `id` is the subject the page focuses, when it takes one. */
export function notificationLinkHref(kind: string, id: number | null): string | null {
  switch (kind) {
    case 'assignment':
      return id ? `/my-tasks?task=${id}` : null
    case 'import':
      return '/imports'
    case 'webhook':
      return '/admin/webhooks'
    case 'delegations':
      return '/account/delegations'
    case 'backups':
      return '/admin/backups'
    case 'setup':
      return '/admin/setup'
    default:
      return null
  }
}

export class NotificationsAdmin {
  constructor(
    private db: Knex,
    /** Without a registry, stored targets are returned as they are. */
    private registry?: Pick<ResourceRegistry, 'has'>
  ) {}

  private target(row: Record<string, any>): Notification['target'] {
    if (!row.resource || row.record_id === null || row.record_id === undefined) return null
    const resource = String(row.resource)
    if (this.registry && !this.registry.has(resource)) return null
    const recordId = Number(row.record_id)
    return { resource, recordId, href: `/resources/${resource}/${recordId}` }
  }

  /** The current state of each task the rows link to; a missing task drops its link. */
  private async taskStates(rows: Record<string, any>[]) {
    const ids = [
      ...new Set(
        rows
          .filter((row) => row.link_kind === 'assignment' && row.link_id)
          .map((row) => Number(row.link_id))
      ),
    ]
    const states = new Map<number, NotificationTaskState>()
    if (!ids.length) return states
    const tasks = await this.db('assignments').whereIn('id', ids).select('id', 'status')
    for (const task of tasks) states.set(Number(task.id), task.status as NotificationTaskState)
    return states
  }

  private link(
    row: Record<string, any>,
    states: Map<number, NotificationTaskState>
  ): Notification['link'] {
    if (!row.link_kind) return null
    const kind = String(row.link_kind) as NotificationLinkKind
    const id = row.link_id === null || row.link_id === undefined ? null : Number(row.link_id)
    const href = notificationLinkHref(kind, id)
    if (!href) return null
    if (kind !== 'assignment') return { kind, href }
    const state = states.get(id!)
    return state ? { kind, href, state } : null
  }

  private present(row: Record<string, any>, states: Map<number, NotificationTaskState>) {
    const target = this.target(row)
    const link = this.link(row, states)
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      readAt: row.read_at ? new Date(row.read_at).toISOString() : null,
      // A grouped notification (#298) shows when its latest comment arrived.
      createdAt: new Date(row.digest_at ?? row.created_at).toISOString(),
      target,
      link,
      href: link?.href ?? target?.href ?? null,
    } satisfies Notification
  }

  /** Unread first, newest first; the cursor remembers which of the two segments it is in. */
  async list(
    userId: number,
    options: { cursor?: string; limit?: number } = {}
  ): Promise<NotificationPage> {
    const limit = pageLimit(options.limit)
    const query = this.db('notifications')
      .where('user_id', userId)
      .orderByRaw('(read_at IS NULL) DESC, id DESC')
      .limit(limit + 1)
    if (options.cursor) {
      const match = /^([ur]):(\d{1,18})$/.exec(options.cursor)
      if (!match) throw new AdulaError(422, 'E_NOTIFICATION_CURSOR', 'مؤشر الصفحة غير صالح')
      const id = Number(match[2])
      if (match[1] === 'u')
        query.where((where) =>
          where
            .where((unread) => unread.whereNull('read_at').where('id', '<', id))
            .orWhereNotNull('read_at')
        )
      else query.whereNotNull('read_at').where('id', '<', id)
    }
    const rows = await query
    const page = rows.slice(0, limit)
    const last = page[page.length - 1]
    const states = await this.taskStates(page)
    return {
      data: page.map((row) => this.present(row, states)),
      nextCursor: rows.length > limit ? `${last.read_at ? 'r' : 'u'}:${last.id}` : null,
      unread: await this.unreadCount(userId),
    }
  }

  async markRead(userId: number, id: number) {
    const owned = await this.db('notifications').where({ id, user_id: userId }).first('id')
    if (!owned) throw new AdulaError(404, 'E_NOTIFICATION_NOT_FOUND', 'الإشعار غير موجود')
    await this.db('notifications')
      .where({ id, user_id: userId })
      .whereNull('read_at')
      .update({ read_at: this.db.fn.now() })
  }

  /** Marks the notification read and returns where it leads (null without a destination). */
  async open(userId: number, id: number) {
    const row = await this.db('notifications').where({ id, user_id: userId }).first()
    if (!row) throw new AdulaError(404, 'E_NOTIFICATION_NOT_FOUND', 'الإشعار غير موجود')
    if (!row.read_at)
      await this.db('notifications')
        .where({ id, user_id: userId })
        .whereNull('read_at')
        .update({ read_at: this.db.fn.now() })
    return this.present(row, await this.taskStates([row])).href
  }

  async markAllRead(userId: number) {
    return this.db('notifications')
      .where('user_id', userId)
      .whereNull('read_at')
      .update({ read_at: this.db.fn.now() })
  }

  async unreadCount(userId: number) {
    const row = await this.db('notifications')
      .where('user_id', userId)
      .whereNull('read_at')
      .count('id as count')
      .first()
    return Number(row?.count ?? 0)
  }
}
