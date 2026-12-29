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

  test('deleting the latest comment quotes the live one before it and keeps the deliveries', async ({
    assert,
  }) => {
    const first = await comment('الأول باقٍ')
    const last = await comment('سري 9182')
    await collaboration().deleteComment('orders', orderId, last.id, reader)
    const [row] = await unread()
    assert.equal(row.title, `تعليقان جديدان على الطلبات ${record}`)
    assert.equal(row.body, 'سارة القارئة: الأول باقٍ')
    assert.equal(Number(row.comment_id), first.id)
    // A live comment remains in the group, so its e-mail and SMS still go out, without 9182.
    assert.equal(row.mail_state, 'pending')
    await channels().deliver()
    assert.deepEqual(mails, [`viewer@example.test|${row.title}|${row.body}`])
    assert.deepEqual(texts, [`+966500000004|${row.title}|${row.body}`])
  })

  test('deleting the only comment sends the neutral text once per channel', async ({ assert }) => {
    const only = await comment('سري 9182')
    await collaboration().deleteComment('orders', orderId, only.id, reader)
    const [row] = await unread()
    assert.equal(row.title, `تعليق جديد على الطلبات ${record}`)
    assert.equal(row.body, 'سارة القارئة: حُذف هذا التعليق.')
    // The deletion rewrites the text and keeps the deliveries, which send that text.
    assert.equal(row.mail_state, 'pending')
    const deliveries = await db('notification_deliveries').select('state', 'error_category')
    assert.deepEqual(deliveries, [{ state: 'pending', error_category: null }])
    await channels().deliver()
    assert.deepEqual(mails, [`viewer@example.test|${row.title}|${row.body}`])
    assert.deepEqual(texts, [`+966500000004|${row.title}|${row.body}`])
    assert.notInclude([...mails, ...texts].join(' '), '9182')
    await channels().deliver()
    assert.lengthOf(mails, 1)
    assert.lengthOf(texts, 1)
  })

  test('a comment after the only one was deleted sends once, with the latest text', async ({
    assert,
  }) => {
    const only = await comment('سري 9182')
    await collaboration().deleteComment('orders', orderId, only.id, reader)
    await comment('الجديد بعد الحذف')
    const [row] = await unread()
    assert.equal(row.digest_count, 2)
    assert.equal(row.body, 'سارة القارئة: الجديد بعد الحذف')
    assert.equal(row.mail_state, 'pending')
    const deliveries = await db('notification_deliveries').select('channel', 'state')
    assert.deepEqual(deliveries, [{ channel: 'sms', state: 'pending' }])
    await channels().deliver()
    assert.deepEqual(mails, [`viewer@example.test|${row.title}|${row.body}`])
    assert.deepEqual(texts, [`+966500000004|${row.title}|${row.body}`])
    // Another comment does not send them a second time while the notification is unread.
    await comment('الرابع')
    await channels().deliver()
    assert.lengthOf(mails, 1)
    assert.lengthOf(texts, 1)
  })

  test('the reviewer’s scenario: delete the second of three, then the worker runs', async ({
    assert,
  }) => {
    await comment('الأول باقٍ')
    const second = await comment('الثاني سيُحذف')
    await collaboration().deleteComment('orders', orderId, second.id, reader)
    await comment('الثالث جديد بعد الحذف')
    await channels().deliver()
    const [row] = await unread()
    assert.equal(row.digest_count, 3)
    assert.equal(row.mail_state, 'sent')
    assert.deepEqual(mails, [`viewer@example.test|${row.title}|${row.body}`])
    assert.deepEqual(texts, [`+966500000004|${row.title}|${row.body}`])
  })

  test('the notification shows the time of its latest comment', async ({ assert }) => {
    await comment('أول')
    await db('notifications').update({ created_at: db.raw("now() - interval '1 hour'") })
    await comment('ثانٍ')
    const [row] = await unread()
    const page = await new NotificationsAdmin(db, registry).list(viewer.id)
    const [item] = page.data
    assert.isNotNull(row.digest_at)
    assert.equal(item.createdAt, new Date(row.digest_at).toISOString())
    assert.isAbove(Date.parse(item.createdAt), Date.parse(new Date(row.created_at).toISOString()))
  })

  /**
   * The follower's notification after B deleted X: the neutral note, never Y, sent once per
   * channel.
   */
  async function assertNeutral(assert: any, secret: string) {
    const [row] = await unread()
    assert.notInclude(`${row.title} ${row.body}`, secret)
    assert.include(row.body, 'حُذف هذا التعليق.')
    assert.equal(row.mail_state, 'pending')
    const deliveries = await db('notification_deliveries').select('state', 'error_category')
    assert.deepEqual(deliveries, [{ state: 'pending', error_category: null }])
    await channels().deliver()
    assert.deepEqual(mails, [`viewer@example.test|${row.title}|${row.body}`])
    assert.deepEqual(texts, [`+966500000004|${row.title}|${row.body}`])
    assert.notInclude([...mails, ...texts].join(' '), secret)
  }

  test('a comment written after the follower lost access is never quoted', async ({ assert }) => {
    const x = await comment('X عام')
    const paths = viewer.orgPaths
    viewer.orgPaths = ['1.3']
    try {
      await comment('Y سري')
      await collaboration().deleteComment('orders', orderId, x.id, reader)
    } finally {
      viewer.orgPaths = paths
    }
    await assertNeutral(assert, 'Y سري')
  })

  test('a follower who lost access is not re-quoted a comment they did receive', async ({
    assert,
  }) => {
    await comment('X عام')
    const last = await comment('Z سري لاحقًا')
    const paths = viewer.orgPaths
    viewer.orgPaths = ['1.3']
    try {
      await collaboration().deleteComment('orders', orderId, last.id, reader)
    } finally {
      viewer.orgPaths = paths
    }
    await assertNeutral(assert, 'Z سري')
  })

  test('a comment written while the follower heard only mentions is never quoted', async ({
    assert,
  }) => {
    const x = await comment('X عام')
    await collaboration().follow('orders', orderId, viewer, 'mentions')
    await comment('Y سري')
    await collaboration().deleteComment('orders', orderId, x.id, reader)
    await assertNeutral(assert, 'Y سري')
  })

  test('a comment written after the follower unfollowed is never quoted', async ({ assert }) => {
    const x = await comment('X عام')
    await collaboration().follow('orders', orderId, viewer, false)
    await comment('Y سري')
    await collaboration().deleteComment('orders', orderId, x.id, reader)
    await assertNeutral(assert, 'Y سري')
  })

  test('a deletion committed after the worker claimed a delivery sends the new text', async ({
    assert,
  }) => {
    const saved = await service().save('orders', admin, { notes: 'عقد ثانٍ', orgUnitId: 2 })
    const other = Number(saved.id)
    await collaboration().follow('orders', other, viewer, true)
    await comment('الأول على العقد')
    const secret = await collaboration().comment('orders', other, reader, { body: 'سري 9182' })
    const sent: string[] = []
    const racing: NotificationChannel = {
      ...sms,
      deliver: async (message) => {
        // Both deliveries are claimed in one batch; the second record's comment is deleted
        // while the first is being sent, before the worker reaches the second.
        if (!sent.length) await collaboration().deleteComment('orders', other, secret.id, reader)
        sent.push(message.text)
      },
    }
    const worker = () => new NotificationChannels(db, [racing])
    await worker().deliver()
    assert.lengthOf(sent, 2)
    assert.equal(sent[1], 'سارة القارئة: حُذف هذا التعليق.')
    assert.notInclude(sent.join(' '), '9182')
    // A later comment does not send the second record's notification again.
    await collaboration().comment('orders', other, reader, { body: 'لاحق' })
    await worker().deliver()
    assert.lengthOf(sent, 2)
  })

  /**
   * A test-only trigger that holds an update of `table` matching `when` on an advisory lock
   * (the gate), so a test can run a second transaction while the first holds its locks.
   */
  async function holdUpdates(table: string, when: string) {
    await db.raw(`CREATE OR REPLACE FUNCTION test_hold() RETURNS trigger AS $$
      BEGIN PERFORM pg_advisory_xact_lock(298298); RETURN NEW; END $$ LANGUAGE plpgsql`)
    await db.raw(`CREATE TRIGGER test_hold BEFORE UPDATE ON ${table} FOR EACH ROW
      WHEN (${when}) EXECUTE FUNCTION test_hold()`)
  }
  async function releaseUpdates(table: string) {
    await db.raw(`DROP TRIGGER IF EXISTS test_hold ON ${table}`)
    await db.raw('DROP FUNCTION IF EXISTS test_hold()')
  }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 25))
  /** The backend of this database that waits on the gate. */
  async function waitForGate(): Promise<number> {
    for (let tries = 0; tries < 400; tries++) {
      const result = await db.raw(
        `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid = 298298
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
      )
      if (result.rows.length) return Number(result.rows[0].pid)
      await pause()
    }
    throw new Error('No transaction reached the gate')
  }
  /**
   * Waits until a backend waits for the transaction of `pid` to end, or until `done()` (the
   * second transaction finished without waiting, as it would without the lock under test).
   */
  async function waitForBlockedOn(pid: number, done: () => boolean) {
    const own = await db.raw(
      `SELECT transactionid::text AS xid FROM pg_locks
         WHERE pid = ? AND locktype = 'transactionid' AND granted`,
      [pid]
    )
    const xid = String(own.rows[0].xid)
    for (let tries = 0; tries < 400 && !done(); tries++) {
      const result = await db.raw(
        `SELECT count(*)::int AS n FROM pg_locks
           WHERE locktype = 'transactionid' AND transactionid::text = ? AND NOT granted`,
        [xid]
      )
      if (result.rows[0].n > 0) return
      await pause()
    }
    if (!done()) throw new Error('No transaction waited on the held one')
  }

  test('a comment that waits on a deletion’s lock is quoted, with its delivery pending', async ({
    assert,
  }) => {
    await comment('الأول باقٍ')
    const x = await comment('سري 9182')
    await holdUpdates('comments', 'NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL')
    const gate = await db.transaction()
    try {
      await gate.raw('SELECT pg_advisory_xact_lock(298298)')
      // The deletion locks the notification, then waits on the gate before it commits.
      const deleting = collaboration().deleteComment('orders', orderId, x.id, reader)
      const pid = await waitForGate()
      // The new comment waits on the deletion's lock on the notification.
      let finished = false
      const commenting = comment('الأحدث أثناء الحذف').finally(() => (finished = true))
      await waitForBlockedOn(pid, () => finished)
      assert.isFalse(finished)
      await gate.commit()
      const [, latest] = await Promise.all([deleting, commenting])
      const [row] = await unread()
      assert.equal(Number(row.comment_id), latest.id)
      assert.equal(row.digest_count, 3)
      assert.equal(row.title, `3 تعليقات جديدة على الطلبات ${record}`)
      assert.equal(row.body, 'سارة القارئة: الأحدث أثناء الحذف')
      assert.equal(row.mail_state, 'pending')
      const deliveries = await db('notification_deliveries').select('state')
      assert.deepEqual(deliveries, [{ state: 'pending' }])
    } finally {
      if (!gate.isCompleted()) await gate.rollback()
      await releaseUpdates('comments')
    }
  })

  /**
   * C1 «… 4242», then C2. Deleting C2 re-quotes C1; `change` deletes or edits C1 after the
   * deletion read it and before it writes. Returns the follower's notification after both.
   */
  async function changeTheRequotedMember(change: (c1: number) => Promise<unknown>) {
    const c1 = await comment('C1 سري 4242')
    const c2 = await comment('C2')
    // Holds the deletion of C2 as it points the notification at C1.
    await holdUpdates(
      'notifications',
      `NEW.comment_id = ${Number(c1.id)} AND OLD.comment_id IS DISTINCT FROM NEW.comment_id`
    )
    const gate = await db.transaction()
    try {
      await gate.raw('SELECT pg_advisory_xact_lock(298298)')
      const deleting = collaboration().deleteComment('orders', orderId, c2.id, reader)
      const pid = await waitForGate()
      let finished = false
      const changing = change(c1.id).finally(() => (finished = true))
      // C1 is share-locked by the deletion, so the change waits for it to commit.
      await waitForBlockedOn(pid, () => finished)
      const waited = !finished
      await gate.commit()
      await Promise.all([deleting, changing])
      const [row] = await unread()
      return { row, waited }
    } finally {
      if (!gate.isCompleted()) await gate.rollback()
      await releaseUpdates('notifications')
    }
  }

  test('deleting the comment a deletion re-quotes, meanwhile, leaves the neutral note', async ({
    assert,
  }) => {
    const { row, waited } = await changeTheRequotedMember((c1) =>
      collaboration().deleteComment('orders', orderId, c1, reader)
    )
    assert.isTrue(waited)
    assert.equal(row.title, `تعليقان جديدان على الطلبات ${record}`)
    assert.equal(row.body, 'سارة القارئة: حُذف هذا التعليق.')
    await channels().deliver()
    assert.deepEqual(mails, [`viewer@example.test|${row.title}|${row.body}`])
    assert.deepEqual(texts, [`+966500000004|${row.title}|${row.body}`])
    assert.notInclude([...mails, ...texts].join(' '), '4242')
  })

  test('editing the comment a deletion re-quotes, meanwhile, leaves the edited note', async ({
    assert,
  }) => {
    const { row, waited } = await changeTheRequotedMember((c1) =>
      collaboration().editComment('orders', orderId, c1, reader, 'C1 بعد التعديل')
    )
    assert.isTrue(waited)
    assert.equal(row.body, 'سارة القارئة: عُدّل هذا التعليق؛ افتح السجل لقراءته.')
    await channels().deliver()
    assert.deepEqual(texts, [`+966500000004|${row.title}|${row.body}`])
    assert.notInclude([...mails, ...texts].join(' '), '4242')
  })

  test('deletions and comments for two followers run together without a deadlock', async ({
    assert,
  }) => {
    await collaboration().follow('orders', orderId, admin, true)
    for (let round = 0; round < 10; round++) {
      const x = await comment(`سيُحذف ${round}`)
      await Promise.all([
        collaboration().deleteComment('orders', orderId, x.id, reader),
        comment(`باقٍ ${round}`),
      ])
    }
    const rows = await db('notifications')
      .where('template_key', 'comment.created')
      .whereNull('read_at')
      .orderBy('user_id')
      .select('user_id', 'digest_count', 'body')
    assert.deepEqual(
      rows.map((row) => [Number(row.user_id), row.digest_count, row.body]),
      [
        [admin.id, 20, 'سارة القارئة: باقٍ 9'],
        [viewer.id, 20, 'سارة القارئة: باقٍ 9'],
      ]
    )
  })

  test('a failed send, then a deletion and a comment, delivers once with the latest text', async ({
    assert,
  }) => {
    let failures = 1
    const flaky: NotificationChannel = {
      ...sms,
      deliver: async (message, recipient, context) => {
        if (failures-- > 0) throw new Error('provider down')
        await sms.deliver(message, recipient, context)
      },
    }
    const worker = () => new NotificationChannels(db, [mailChannel(send), flaky])
    const x = await comment('سري 9182')
    await worker().deliver()
    const [failed] = await db('notification_deliveries').select('state', 'lease_id')
    assert.equal(failed.state, 'pending')
    assert.isNotNull(failed.lease_id)
    // Within the retry delay: the deletion and the new comment leave the one delivery as is.
    await collaboration().deleteComment('orders', orderId, x.id, reader)
    await comment('الأحدث بعد الحذف')
    await worker().deliver()
    assert.lengthOf(texts, 0)
    await db('notification_deliveries').update({
      next_attempt_at: db.raw("now() - interval '1 second'"),
    })
    await worker().deliver()
    const [row] = await unread()
    assert.deepEqual(texts, [`+966500000004|${row.title}|${row.body}`])
    assert.equal(row.body, 'سارة القارئة: الأحدث بعد الحذف')
    await comment('لاحق')
    await worker().deliver()
    assert.lengthOf(texts, 1)
  })

  test('a delivery that expired while it was being sent is not sent again', async ({ assert }) => {
    const sent: string[] = []
    const sweeping: NotificationChannel = {
      ...sms,
      deliver: async (message) => {
        // The day-old sweep marks the row while the provider call is in flight.
        await db('notification_deliveries')
          .where('notification_id', message.id)
          .update({ state: 'skipped', error_category: 'expired' })
        sent.push(message.text)
      },
    }
    const worker = () => new NotificationChannels(db, [sweeping])
    await comment('X')
    await worker().deliver()
    await comment('Y')
    await worker().deliver()
    assert.lengthOf(sent, 1)
    const deliveries = await db('notification_deliveries').select('state', 'error_category')
    assert.deepEqual(deliveries, [{ state: 'skipped', error_category: 'expired' }])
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
