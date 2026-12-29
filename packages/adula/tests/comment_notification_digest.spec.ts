import { test } from '@japa/runner'
import {
  DEFAULT_TEMPLATES,
  MessageTemplates,
  NotificationChannels,
  NotificationsAdmin,
  RecordCollaboration,
  ResourceService,
  mailChannel,
  type MailSender,
  type NotificationChannel,
} from '../index.js'
import { newCommentsPhrase } from '../src/core/message_templates.js'
import { admin, db, reader, registry, setup } from './helpers.js'
import { addUserProfileColumns, seedActor, viewer as aViewer } from './helpers/actors.js'

/** Follows orders in unit 1.2 and reads them. */
const viewer = aViewer()
const actors = new Map([admin, reader, viewer].map((actor) => [actor.id, actor]))
const loader = { load: async (id: number) => actors.get(id)! }

const mails: string[] = []
const send: MailSender = async (message) => {
  mails.push(`${message.to}|${message.subject}|${message.text}`)
}
const texts: string[] = []
const sms: NotificationChannel = {
  key: 'sms',
  label: { ar: 'رسالة نصية' },
  delivery: 'opt-in',
  address: (value) => String(value),
  deliver: async (message, recipient) => {
    texts.push(`${recipient.address}|${message.subject}|${message.text}`)
  },
}

// #298: unread comment notifications of one record are grouped per follower.
test.group('Comment notification digest (#298)', (group) => {
  let orderId: number
  /** The record as the follower reads its name: «title». */
  let record: string
  const service = () => new ResourceService(db, registry)
  const collaboration = () => new RecordCollaboration(db, service(), loader)
  const channels = () => new NotificationChannels(db, [mailChannel(send), sms])
  const comment = (body: string) => collaboration().comment('orders', orderId, reader, { body })
  const unread = () =>
    db('notifications')
      .where({ user_id: viewer.id, template_key: 'comment.created' })
      .whereNull('read_at')
      .orderBy('id')
      .select('*')

  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor(admin, { fullName: 'مدير النظام' })
    await seedActor(reader, { fullName: 'سارة القارئة' })
    await seedActor(viewer, { email: 'viewer@example.test', fullName: 'منى المتابعة' })
    const saved = await service().save('orders', admin, { notes: 'عقد التوريد', orgUnitId: 2 })
    orderId = Number(saved.id)
    const titles = await service().titles('orders', [orderId], viewer)
    record = `«${titles.get(orderId)}»`
  })
  group.each.setup(async () => {
    mails.length = 0
    texts.length = 0
    await db('comment_mentions').del()
    await db('notification_deliveries').del()
    await db('notifications').del()
    await db('comments').del()
    await db('followers').del()
    await db('user_notification_channels').del()
    await db('message_templates').del()
    // External delivery of comment notifications, as a project may enable it.
    const { subject, body } = DEFAULT_TEMPLATES['comment.created']
    await new MessageTemplates(db).update('comment.created', { subject, body, mail: true }, 1)
    await db('user_notification_channels').insert({
      user_id: viewer.id,
      channel: 'sms',
      enabled: true,
      address: '+966500000004',
      confirmed_at: db.fn.now(),
    })
    await collaboration().follow('orders', orderId, viewer, true)
  })

  test('three comments make one unread notification with the count and the latest comment', async ({
    assert,
  }) => {
    await comment('أول ملاحظة على العقد')
    await comment('ثاني ملاحظة')
    const last = await comment('آخر ملاحظة: الدفعة متأخرة')
    const rows = await unread()
    assert.lengthOf(rows, 1)
    const [row] = rows
    assert.equal(row.digest_count, 3)
    assert.equal(row.title, `3 تعليقات جديدة على الطلبات ${record}`)
    assert.equal(row.body, 'سارة القارئة: آخر ملاحظة: الدفعة متأخرة')
    assert.equal(Number(row.comment_id), last.id)
    // The notifications page shows that one entry, unread.
    const page = await new NotificationsAdmin(db, registry).list(viewer.id)
    assert.equal(page.unread, 1)
    assert.deepEqual(
      page.data.map((item) => [item.title, item.body, item.readAt]),
      [[row.title, row.body, null]]
    )
    // One delivery per channel: one e-mail and one SMS, both with the grouped text.
    assert.equal(row.mail_state, 'pending')
    const deliveries = await db('notification_deliveries').where('notification_id', row.id)
    assert.deepEqual(
      deliveries.map((delivery) => [delivery.channel, delivery.state]),
      [['sms', 'pending']]
    )
    await channels().deliver()
    assert.deepEqual(mails, [`viewer@example.test|${row.title}|${row.body}`])
    assert.deepEqual(texts, [`+966500000004|${row.title}|${row.body}`])
  })

  test('a delivery already sent is not repeated while the notification is unread', async ({
    assert,
  }) => {
    await comment('أول ملاحظة')
    await channels().deliver()
    assert.lengthOf(mails, 1)
    assert.lengthOf(texts, 1)
    await comment('ثانية')
    await comment('ثالثة')
    await channels().deliver()
    assert.lengthOf(mails, 1)
    assert.lengthOf(texts, 1)
    const [row] = await unread()
    assert.equal(row.digest_count, 3)
    assert.equal(row.mail_state, 'sent')
    assert.lengthOf(await db('notification_deliveries'), 1)
  })

  test('concurrent comments update one notification', async ({ assert }) => {
    const bodies = ['أ', 'ب', 'ج', 'د', 'هـ']
    await Promise.all(bodies.map((body) => comment(`تعليق متزامن ${body}`)))
    const rows = await unread()
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].digest_count, 5)
    assert.equal(rows[0].title, `5 تعليقات جديدة على الطلبات ${record}`)
    assert.lengthOf(await db('notification_deliveries'), 1)
  })

  test('after the notification is read, the next comment starts a new one', async ({ assert }) => {
    await comment('أول')
    await comment('ثانٍ')
    const [first] = await unread()
    assert.equal(first.title, `تعليقان جديدان على الطلبات ${record}`)
    await new NotificationsAdmin(db, registry).markRead(viewer.id, first.id)
    await comment('بعد القراءة')
    const rows = await unread()
    assert.lengthOf(rows, 1)
    assert.notEqual(rows[0].id, first.id)
    assert.equal(rows[0].digest_count, 1)
    assert.equal(rows[0].title, `تعليق جديد على الطلبات ${record}`)
    assert.equal(rows[0].body, 'سارة القارئة: بعد القراءة')
    // The new notification has its own e-mail and SMS.
    assert.equal(rows[0].mail_state, 'pending')
    assert.lengthOf(await db('notification_deliveries').where('notification_id', rows[0].id), 1)
    const read = await db('notifications').where('id', first.id).first()
    assert.equal(read.digest_count, 2)
  })

  test('deleting the latest comment keeps the count and withdraws the quoted text', async ({
    assert,
  }) => {
    await comment('أول')
    const last = await comment('سري 9182')
    await collaboration().deleteComment('orders', orderId, last.id, reader)
    const [row] = await unread()
    assert.equal(row.title, `تعليقان جديدان على الطلبات ${record}`)
    assert.notInclude(row.body, '9182')
    assert.equal(row.mail_state, 'skipped')
  })

  test('the count reads as an employee writes it', ({ assert }) => {
    assert.deepEqual([1, 2, 3, 10, 11, 99, 100, 102, 103, 111].map(newCommentsPhrase), [
      'تعليق جديد',
      'تعليقان جديدان',
      '3 تعليقات جديدة',
      '10 تعليقات جديدة',
      '11 تعليقًا جديدًا',
      '99 تعليقًا جديدًا',
      '100 تعليق جديد',
      '102 تعليق جديد',
      '103 تعليقات جديدة',
      '111 تعليقًا جديدًا',
    ])
  })
})
