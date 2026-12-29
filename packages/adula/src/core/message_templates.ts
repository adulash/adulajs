import { randomUUID } from 'node:crypto'
import type { Knex } from 'knex'
import { AdulaError } from '../admin/errors.js'
import {
  targetColumns,
  type NotificationDestination,
  type NotificationTarget,
} from '../services/settings.js'
import { PLACEHOLDER } from './template_language.js'
import { canSignIn, signInEnabledSql } from './sign_in.js'

export type TemplateDefinition = {
  label: string
  subject: string
  body: string
  /** Variables available as {{name}}; unknown placeholders are refused on edit. */
  variables: string[]
  /** Whether notifications from this template are also delivered by e-mail. */
  mail: boolean
}
export type MessageTemplate = TemplateDefinition & {
  key: string
  customized: boolean
  updatedAt: string | null
}
export type RenderedMessage = { subject: string; body: string; mail: boolean }

/**
 * Record templates name the record with `{{record}}`: its title in guillemets («…») read
 * under the recipient's access, or `#id` when the recipient cannot read a title (#120).
 * `{{id}}` stays available for projects that edited a template before `record` existed.
 *
 * Package-owned defaults. Projects edit wording in the message_templates table;
 * an upgrade can change a default without overwriting a project's edit.
 */
export const DEFAULT_TEMPLATES: Record<string, TemplateDefinition> = {
  'comment.mentioned': {
    label: 'إشارة في تعليق',
    subject: 'أشار إليك {{author}}',
    body: 'في {{resource}} {{record}}: {{excerpt}}',
    variables: ['author', 'resource', 'record', 'id', 'excerpt'],
    mail: true,
  },
  // Unread comments on one record are grouped into one notification (#298): `{{comments}}`
  // reads «تعليق جديد», «تعليقان جديدان», «3 تعليقات جديدة»; the body quotes the latest one.
  'comment.created': {
    label: 'تعليق على سجل تتابعه',
    subject: '{{comments}} على {{resource}} {{record}}',
    body: '{{author}}: {{excerpt}}',
    variables: ['author', 'resource', 'record', 'id', 'excerpt', 'count', 'comments'],
    mail: false,
  },
  'record.changed': {
    label: 'تغيير سجل تتابعه',
    subject: '{{change}} {{resource}} {{record}}',
    body: 'سجل تتابعه تغيّر.',
    variables: ['change', 'resource', 'record', 'id'],
    mail: false,
  },
  'assignment.created': {
    label: 'مهمة جديدة',
    subject: 'مهمة جديدة مسندة إليك',
    body: '{{title}} — {{resource}} {{record}}',
    variables: ['title', 'resource', 'record', 'id', 'due'],
    mail: true,
  },
  'assignment.approval': {
    label: 'طلب موافقة',
    subject: 'موافقة مطلوبة منك',
    body: '{{title}} — {{resource}} {{record}}',
    variables: ['title', 'resource', 'record', 'id', 'due'],
    mail: true,
  },
  'assignment.done': {
    label: 'إنجاز مهمة أسندتها',
    subject: 'أُنجزت مهمة أسندتها',
    body: '{{title}} — {{resource}} {{record}}',
    variables: ['title', 'resource', 'record', 'id'],
    mail: false,
  },
  'assignment.cancelled': {
    label: 'إلغاء مهمة مسندة إليك',
    subject: 'أُلغيت مهمة مسندة إليك',
    body: '{{title}} — {{resource}} {{record}}',
    variables: ['title', 'resource', 'record', 'id'],
    mail: false,
  },
  'workflow.decided': {
    label: 'نتيجة تدفق عمل',
    subject: '{{outcome}}: {{resource}} {{record}}',
    body: '{{workflow}} — {{step}}',
    variables: ['outcome', 'resource', 'record', 'id', 'workflow', 'step'],
    mail: true,
  },
  'workflow.failed': {
    label: 'فشل خطوة تدفق',
    subject: 'فشلت خطوة في تدفق {{workflow}}',
    body: '{{resource}} {{record}} — {{error}}',
    variables: ['workflow', 'resource', 'record', 'id', 'error'],
    mail: true,
  },
  'workflow.delegated': {
    label: 'تفويض موافقات إليك',
    subject: 'فوّض إليك {{delegator}} موافقاته',
    body: 'من {{from}} إلى {{to}}. تظهر الموافقات المفوّضة في مهامي.',
    variables: ['delegator', 'from', 'to'],
    mail: true,
  },
  'workflow.sla_due_soon': {
    label: 'اقتراب موعد موافقة',
    subject: 'يقترب موعد موافقة مطلوبة منك',
    body: '{{title}} — {{resource}} {{record}}، الموعد {{due}}',
    variables: ['title', 'resource', 'record', 'id', 'due'],
    mail: true,
  },
  'workflow.sla_overdue': {
    label: 'تأخر موافقة',
    subject: 'تأخرت موافقة مطلوبة منك',
    body: '{{title}} — {{resource}} {{record}}، كان الموعد {{due}}',
    variables: ['title', 'resource', 'record', 'id', 'due'],
    mail: true,
  },
  'workflow.sla_escalated': {
    label: 'تصعيد موافقة متأخرة',
    subject: 'صُعّدت إليك موافقة متأخرة',
    body: '{{title}} — {{resource}} {{record}}، المكلّف {{assignee}}، كان الموعد {{due}}',
    variables: ['title', 'resource', 'record', 'id', 'assignee', 'due'],
    mail: true,
  },
  'webhook.failed': {
    label: 'تعطل Webhook',
    subject: 'تعذّر تسليم Webhook: {{name}}',
    body: '{{event}} — {{error}}',
    variables: ['name', 'event', 'error'],
    mail: true,
  },
  'import.finished': {
    label: 'اكتمال استيراد',
    subject: 'اكتمل استيراد {{resource}}',
    body: 'نجح {{created}} صفاً، وفشل {{failed}}.',
    variables: ['resource', 'created', 'failed'],
    mail: false,
  },
}

const SUBJECT_LIMIT = 200
const BODY_LIMIT = 4000

export function renderTemplate(text: string, variables: Record<string, unknown>) {
  return text.replace(PLACEHOLDER, (_, name: string) => {
    const value = variables[name]
    return value === null || value === undefined ? '' : String(value)
  })
}

/**
 * A caller that names a record by `id` alone still fills `{{record}}`: as `#id`, the
 * text every record template showed before titles (#120).
 */
function withRecordName(variables: Record<string, unknown>): Record<string, unknown> {
  // A notification that stands for one comment reads «تعليق جديد» (#298).
  if (variables.comments === undefined || variables.comments === null) {
    const count = Number(variables.count ?? 1)
    variables = { ...variables, count, comments: newCommentsPhrase(count) }
  }
  const { record, id } = variables
  if ((record !== null && record !== undefined) || id === null || id === undefined || id === '')
    return variables
  return { ...variables, record: `#${id}` }
}

/** Message templates: package defaults plus per-deployment overrides edited by administrators. */
export class MessageTemplates {
  constructor(
    private db: Knex,
    private definitions: Record<string, TemplateDefinition> = DEFAULT_TEMPLATES
  ) {}

  async list(): Promise<MessageTemplate[]> {
    const rows = await this.db('message_templates').select('*')
    const overrides = new Map(rows.map((row) => [String(row.key), row]))
    return Object.entries(this.definitions).map(([key, definition]) => {
      const row = overrides.get(key)
      return {
        key,
        ...definition,
        subject: row ? String(row.subject) : definition.subject,
        body: row ? String(row.body) : definition.body,
        mail: row ? Boolean(row.mail) : definition.mail,
        customized: Boolean(row),
        updatedAt: row ? new Date(row.updated_at).toISOString() : null,
      }
    })
  }

  async render(
    key: string,
    variables: Record<string, unknown>,
    db: Knex = this.db
  ): Promise<RenderedMessage> {
    const definition = this.definition(key)
    const row = await db('message_templates').where('key', key).first()
    variables = withRecordName(variables)
    return {
      subject: renderTemplate(row ? String(row.subject) : definition.subject, variables).slice(
        0,
        255
      ),
      body: renderTemplate(row ? String(row.body) : definition.body, variables),
      mail: row ? Boolean(row.mail) : definition.mail,
    }
  }

  async update(
    key: string,
    input: { subject: unknown; body: unknown; mail?: unknown },
    actorId: number
  ) {
    const definition = this.definition(key)
    const subject = typeof input.subject === 'string' ? input.subject.trim() : ''
    const body = typeof input.body === 'string' ? input.body.trim() : ''
    if (!subject || subject.length > SUBJECT_LIMIT)
      throw new AdulaError(422, 'E_TEMPLATE_SUBJECT', 'العنوان مطلوب ولا يتجاوز 200 حرف')
    if (!body || body.length > BODY_LIMIT)
      throw new AdulaError(422, 'E_TEMPLATE_BODY', 'نص الرسالة مطلوب ولا يتجاوز 4000 حرف')
    for (const text of [subject, body])
      for (const [, name] of text.matchAll(PLACEHOLDER))
        if (!definition.variables.includes(name))
          throw new AdulaError(422, 'E_TEMPLATE_VARIABLE', `متغير غير معروف في القالب: ${name}`)
    const mail = input.mail === undefined ? definition.mail : input.mail === true
    await this.db('message_templates')
      .insert({ key, subject, body, mail, updated_by: actorId, updated_at: this.db.fn.now() })
      .onConflict('key')
      .merge(['subject', 'body', 'mail', 'updated_by', 'updated_at'])
  }

  async reset(key: string) {
    this.definition(key)
    await this.db('message_templates').where('key', key).del()
  }

  /** Example output with sample values, for the editor preview. */
  preview(key: string, input: { subject: string; body: string }) {
    const definition = this.definition(key)
    const sample = Object.fromEntries(definition.variables.map((name) => [name, `‹${name}›`]))
    return {
      subject: renderTemplate(input.subject, sample),
      body: renderTemplate(input.body, sample),
    }
  }

  private definition(key: string) {
    const definition = Object.hasOwn(this.definitions, key) ? this.definitions[key] : undefined
    if (!definition) throw new AdulaError(404, 'E_TEMPLATE_NOT_FOUND', 'القالب غير موجود')
    return definition
  }
}

/** The built-in channels: the notification row itself and the mail_state e-mail queue. */
export const IN_APP_CHANNEL = 'in_app'
export const MAIL_CHANNEL = 'mail'

/**
 * Inserts a templated notification in the caller's transaction. A template with mail
 * (external delivery) enabled marks the row for the mail worker (deliverNotificationMail)
 * unless the user turned e-mail off, and queues one notification_deliveries row per
 * other channel the user enabled with an address (see core/notification_channels.ts).
 */
export async function notifyWithTemplate(
  db: Knex,
  userId: number,
  key: string,
  variables: Record<string, unknown>,
  templates = new MessageTemplates(db),
  target?: NotificationDestination | null
): Promise<void> {
  await insertTemplatedNotification(db, userId, key, variables, templates, target)
}

/**
 * notifyWithTemplate that also names the comment the notification quotes and returns the
 * notification id. Internal (not exported from the package): RecordCollaboration links
 * comment notifications so deleting or editing the comment withdraws the quoted text.
 */
export async function insertTemplatedNotification(
  db: Knex,
  userId: number,
  key: string,
  variables: Record<string, unknown>,
  templates = new MessageTemplates(db),
  target?: NotificationDestination | null,
  link: { commentId?: number; digest?: string } = {}
): Promise<number> {
  const message = await templates.render(key, withRecordName(variables), db)
  const preferences: {
    channel: string
    enabled: boolean
    address: string | null
    confirmed_at: Date | null
  }[] = message.mail
    ? await db('user_notification_channels')
        .where('user_id', userId)
        .select('channel', 'enabled', 'address', 'confirmed_at')
    : []
  const mailOff = preferences.some((row) => row.channel === MAIL_CHANNEL && !row.enabled)
  const external = preferences.filter(
    (row) =>
      row.enabled &&
      row.address &&
      // Only a number confirmed by its one-time code receives messages.
      row.confirmed_at &&
      row.channel !== MAIL_CHANNEL &&
      row.channel !== IN_APP_CHANNEL
  )
  const insert = async (trx: Knex) => {
    if (link.digest)
      return insertDigest(trx, userId, key, variables, templates, message, external, {
        digest: link.digest,
        commentId: link.commentId,
        target,
        mailOff,
      })
    const [row] = await trx('notifications')
      .insert({
        user_id: userId,
        title: message.subject,
        body: message.body,
        template_key: key,
        mail_state: message.mail ? (mailOff ? 'skipped' : 'pending') : null,
        ...targetColumns(target),
        ...(link.commentId ? { comment_id: link.commentId } : {}),
      })
      .returning('id')
    if (external.length)
      await trx('notification_deliveries').insert(
        external.map((preference) => ({
          id: randomUUID(),
          notification_id: row.id,
          channel: preference.channel,
        }))
      )
    return Number(row.id)
  }
  // The row and its deliveries commit together; a caller's transaction is used as-is.
  if ((!external.length && !link.digest) || (db as Knex.Transaction).isTransaction)
    return insert(db)
  return db.transaction(insert)
}

/**
 * How a count of comments reads in Arabic: «تعليق جديد», «تعليقان جديدان», «3 تعليقات
 * جديدة», «11 تعليقًا جديدًا», «100 تعليق جديد».
 */
export function newCommentsPhrase(count: number) {
  if (count <= 1) return 'تعليق جديد'
  if (count === 2) return 'تعليقان جديدان'
  const rest = count % 100
  if (rest >= 3 && rest <= 10) return `${count} تعليقات جديدة`
  if (rest >= 11) return `${count} تعليقًا جديدًا`
  return `${count} تعليق جديد`
}

/**
 * Inserts the user's unread notification of a group (#298) or, while one is unread, updates
 * it: the count grows, the text quotes the latest event and `comment_id` names the latest
 * comment. The partial unique index on unread groups makes this one statement safe under
 * concurrency. Deliveries stay one per channel while the notification is unread: a pending
 * e-mail or channel delivery sends the latest text, and one already sent is not repeated.
 */
async function insertDigest(
  trx: Knex,
  userId: number,
  key: string,
  variables: Record<string, unknown>,
  templates: MessageTemplates,
  first: RenderedMessage,
  external: { channel: string }[],
  options: {
    digest: string
    commentId?: number
    target?: NotificationDestination | null
    mailOff: boolean
  }
): Promise<number> {
  const columns = {
    user_id: userId,
    title: first.subject,
    body: first.body,
    template_key: key,
    mail_state: first.mail ? (options.mailOff ? 'skipped' : 'pending') : null,
    ...targetColumns(options.target),
    comment_id: options.commentId ?? null,
    digest_key: options.digest,
  }
  const names = Object.keys(columns)
  // An unread group keeps one e-mail: one already sent (or failed for good) is not sent again.
  // Otherwise the group takes the e-mail state of this comment, so a pending e-mail stays one
  // message and one withdrawn when its last comment was deleted is pending again.
  const result = await trx.raw(
    `INSERT INTO notifications AS n (${names.map(() => '??').join(', ')})
     VALUES (${names.map(() => '?').join(', ')})
     ON CONFLICT (user_id, digest_key) WHERE digest_key IS NOT NULL AND read_at IS NULL
     DO UPDATE SET digest_count = n.digest_count + 1, body = EXCLUDED.body,
       comment_id = EXCLUDED.comment_id, digest_at = now(),
       mail_state = CASE WHEN n.mail_state IN ('sent', 'failed') THEN n.mail_state
                         ELSE EXCLUDED.mail_state END
     RETURNING id, digest_count`,
    [...names, ...Object.values(columns)]
  )
  const id = Number(result.rows[0].id)
  const count = Number(result.rows[0].digest_count)
  // The group's members: a deletion re-quotes only a comment that reached this recipient.
  if (options.commentId)
    await trx('notification_digest_comments')
      .insert({ notification_id: id, comment_id: options.commentId })
      .onConflict(['notification_id', 'comment_id'])
      .ignore()
  if (count > 1) {
    const message = await templates.render(
      key,
      { ...withRecordName(variables), count, comments: newCommentsPhrase(count) },
      trx
    )
    await trx('notifications')
      .where('id', id)
      .update({ title: message.subject, body: message.body })
  }
  if (external.length)
    await trx('notification_deliveries')
      .insert(
        external.map((preference) => ({
          id: randomUUID(),
          notification_id: id,
          channel: preference.channel,
        }))
      )
      .onConflict(['notification_id', 'channel'])
      // A delivery withdrawn (its comment was deleted) or expired before it was sent is
      // pending again with the latest text; one pending, sent or failed stays as it is. One
      // still leased by a channel worker stays withdrawn: the worker may be sending it now,
      // and a free row would let a second worker send it again. The lease ends at
      // `next_attempt_at`.
      .merge({
        state: 'pending',
        attempts: 0,
        error_category: null,
        lease_id: null,
        next_attempt_at: trx.fn.now(),
        created_at: trx.fn.now(),
      })
      .where('notification_deliveries.state', 'skipped')
      .whereIn('notification_deliveries.error_category', ['withdrawn', 'expired'])
      .where((free) =>
        free
          .whereNull('notification_deliveries.lease_id')
          .orWhere('notification_deliveries.next_attempt_at', '<=', trx.fn.now())
      )
  return id
}

export type MailSender = (message: {
  to: string
  name: string | null
  subject: string
  text: string
  /** The record the notification is about; build an absolute link from the application URL. */
  target?: NotificationTarget | null
  /**
   * The notification's open address (`/notifications/:id/open`) when it leads somewhere:
   * opening it marks the notification read, opens the record or the page where the reader
   * acts, and returns to the notifications page. Prefer it to a record link.
   */
  open?: string | null
}) => Promise<void>

/**
 * Delivers pending notification e-mails. Rows are claimed with SKIP LOCKED so
 * several workers never send the same message; failures are retried three times.
 */
export async function deliverNotificationMail(db: Knex, send: MailSender, limit = 50) {
  let sent = 0
  let failed = 0
  await db.transaction(async (trx) => {
    const rows = await trx('notifications as n')
      .join('users as u', 'u.id', 'n.user_id')
      .where('n.mail_state', 'pending')
      .orderBy('n.id')
      .limit(limit)
      .forUpdate('n')
      .skipLocked()
      .select(
        'n.id',
        'n.title',
        'n.body',
        'n.mail_attempts',
        'n.resource',
        'n.record_id',
        'n.link_kind',
        'u.email',
        'u.full_name',
        'u.disabled_at',
        trx.raw(`${signInEnabledSql('u')} as sign_in_enabled`)
      )
    for (const row of rows) {
      // No mail to a person who cannot sign in (ADR 058 §3).
      if (!canSignIn(row)) {
        await trx('notifications').where('id', row.id).update({ mail_state: 'skipped' })
        continue
      }
      try {
        await send({
          to: String(row.email),
          name: row.full_name ? String(row.full_name) : null,
          subject: String(row.title),
          text: String(row.body),
          target:
            row.resource && row.record_id !== null
              ? { resource: String(row.resource), recordId: Number(row.record_id) }
              : null,
          open:
            (row.resource && row.record_id !== null) || row.link_kind
              ? `/notifications/${row.id}/open`
              : null,
        })
        await trx('notifications')
          .where('id', row.id)
          .update({ mail_state: 'sent', mailed_at: trx.fn.now() })
        sent++
      } catch (error) {
        const attempts = Number(row.mail_attempts ?? 0) + 1
        await trx('notifications')
          .where('id', row.id)
          .update({
            mail_state: attempts >= 3 ? 'failed' : 'pending',
            mail_attempts: attempts,
            mail_error: String((error as Error).message ?? error).slice(0, 500),
          })
        failed++
      }
    }
  })
  return { sent, failed }
}

export type NotificationSignal = { userId: number; id: number }

/**
 * Holds one database connection that LISTENs for committed notifications and
 * calls onSignal for each. Reconnects after connection loss. Returns a stop function.
 */
export function listenForNotifications(
  db: Knex,
  onSignal: (signal: NotificationSignal) => void,
  options: { retryMs?: number; onError?: (error: unknown) => void } = {}
) {
  let stopped = false
  let connection: any
  let timer: NodeJS.Timeout | undefined
  const connect = async () => {
    try {
      connection = await db.client.acquireConnection()
      connection.on('notification', (message: { channel: string; payload?: string }) => {
        if (message.channel !== 'adula_notifications' || !message.payload) return
        try {
          const parsed = JSON.parse(message.payload)
          if (Number.isSafeInteger(parsed.userId) && Number.isSafeInteger(parsed.id))
            onSignal({ userId: parsed.userId, id: parsed.id })
        } catch (error) {
          options.onError?.(error)
        }
      })
      connection.once('error', (error: unknown) => {
        options.onError?.(error)
        void reconnect()
      })
      await connection.query('LISTEN adula_notifications')
    } catch (error) {
      options.onError?.(error)
      void reconnect()
    }
  }
  const release = async () => {
    const current = connection
    connection = undefined
    if (!current) return
    current.removeAllListeners('notification')
    try {
      await current.query('UNLISTEN *')
    } catch {}
    // A broken connection is destroyed rather than returned to the pool.
    await db.client.releaseConnection(current).catch(() => {})
  }
  const reconnect = async () => {
    await release()
    if (stopped) return
    timer = setTimeout(() => void connect(), options.retryMs ?? 2000)
    timer.unref?.()
  }
  void connect()
  return async () => {
    stopped = true
    if (timer) clearTimeout(timer)
    await release()
  }
}
