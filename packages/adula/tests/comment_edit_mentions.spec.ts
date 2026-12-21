import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import knex, { type Knex } from 'knex'
import { RecordCollaboration, ResourceService } from '../index.js'
import { DELETED_COMMENT_BODY } from '../src/database/schema.js'
import { admin, db, reader, registry, setup, testConnection } from './helpers.js'
import { failure } from './helpers/failure.js'
import {
  addUserProfileColumns,
  outsider as anOutsider,
  seedActor,
  viewer as aViewer,
} from './helpers/actors.js'

/** A user of unit 1.3: cannot read the unit 1.2 order, so cannot be mentioned on it. */
const outsider = anOutsider()
/** Reads orders in unit 1.2. */
const viewer = aViewer()
const actors = new Map([admin, reader, outsider, viewer].map((actor) => [actor.id, actor]))
const loader = { load: async (id: number) => actors.get(id)! }

/** Two connections, three-second wait: an access check off the held transaction fails here. */
function smallPool(): Knex {
  return knex({
    client: 'pg',
    connection: testConnection,
    pool: { min: 0, max: 2 },
    acquireConnectionTimeout: 3000,
    searchPath: ['adula_test', 'public'],
  })
}

// #125: editing a comment can change its mentions, with the checks and notifications of a
// new comment, and notifies only the users it newly mentions.
test.group('Editing a comment changes its mentions (#125)', (group) => {
  let orderId: number
  let title: string
  const service = () => new ResourceService(db, registry)
  const collaboration = () => new RecordCollaboration(db, service(), loader)

  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor(admin, { fullName: 'مدير النظام' })
    await seedActor(reader, { fullName: 'سارة القارئة' })
    await seedActor(outsider, { email: 'outsider@example.test', fullName: 'خالد الخارجي' })
    await seedActor(viewer, { email: 'viewer@example.test', fullName: 'منى المتابعة' })
    const saved = await service().save('orders', admin, { notes: 'عقد التوريد', orgUnitId: 2 })
    orderId = Number(saved.id)
    const titles = await service().titles('orders', [orderId], reader)
    title = titles.get(orderId)!
  })
  group.each.setup(async () => {
    await db('comment_mentions').del()
    await db('notification_deliveries').del()
    await db('notifications').del()
    await db('comments').del()
    await db('followers').del()
  })

  const mentionRows = async (commentId: number) => {
    const rows = await db('comment_mentions')
      .where('comment_id', commentId)
      .orderBy('user_id')
      .pluck('user_id')
    return rows.map(Number)
  }
  const mentionNotices = async () => {
    const rows = await db('notifications')
      .where('template_key', 'comment.mentioned')
      .orderBy('id')
      .select('user_id', 'title', 'body', 'comment_id', 'resource', 'record_id')
    return rows.map((row) => ({
      ...row,
      user_id: Number(row.user_id),
      comment_id: Number(row.comment_id),
      record_id: Number(row.record_id),
    }))
  }
  const mentionsShown = async (commentId: number) => {
    const state = await collaboration().state('orders', orderId, admin)
    return state.comments.find((comment) => comment.id === commentId)!.mentions
  }

  test('adding a mention on edit records it and notifies that user once', async ({ assert }) => {
    const comment = await collaboration().comment('orders', orderId, admin, {
      body: 'النص الأول',
    })
    await collaboration().editComment('orders', orderId, comment.id, admin, 'راجعي البند الثاني', {
      mentions: [reader.id],
    })
    assert.deepEqual(await mentionRows(comment.id), [reader.id])
    assert.deepEqual(await mentionsShown(comment.id), [{ id: reader.id, name: 'سارة القارئة' }])
    assert.deepEqual(await mentionNotices(), [
      {
        user_id: reader.id,
        title: 'أشار إليك مدير النظام',
        body: `في الطلبات «${title}»: راجعي البند الثاني`,
        comment_id: comment.id,
        resource: 'orders',
        record_id: orderId,
      },
    ])

    // Editing again, with the same mentions or without any, notifies nobody again.
    await collaboration().editComment('orders', orderId, comment.id, admin, 'تصحيح', {
      mentions: [reader.id],
    })
    await collaboration().editComment('orders', orderId, comment.id, admin, 'تصحيح ثانٍ')
    assert.deepEqual(await mentionRows(comment.id), [reader.id])
    const notices = await mentionNotices()
    assert.lengthOf(notices, 1)
    // The earlier notification keeps the neutral edited excerpt, as before.
    assert.notInclude(notices[0].body, 'البند')
  })

  test('a second mention notifies only the newly mentioned user', async ({ assert }) => {
    const comment = await collaboration().comment('orders', orderId, admin, {
      body: 'النص الأول',
      mentions: [reader.id],
    })
    await collaboration().editComment('orders', orderId, comment.id, admin, 'وأنتِ أيضاً', {
      // The author is ignored, as on a new comment; duplicates count once.
      mentions: [reader.id, viewer.id, viewer.id, admin.id],
    })
    assert.deepEqual(await mentionRows(comment.id), [reader.id, viewer.id])
    const notices = await mentionNotices()
    assert.deepEqual(
      notices.map((row) => row.user_id),
      [reader.id, viewer.id]
    )
    assert.equal(notices[1].body, `في الطلبات «${title}»: وأنتِ أيضاً`)
  })

  test('removing a mention on edit removes its row', async ({ assert }) => {
    const comment = await collaboration().comment('orders', orderId, admin, {
      body: 'النص الأول',
      mentions: [reader.id, viewer.id],
    })
    await collaboration().editComment('orders', orderId, comment.id, admin, 'لسارة فقط', {
      mentions: [reader.id],
    })
    assert.deepEqual(await mentionRows(comment.id), [reader.id])
    await collaboration().editComment('orders', orderId, comment.id, admin, 'بلا إشارات', {
      mentions: [],
    })
    assert.deepEqual(await mentionRows(comment.id), [])
    assert.deepEqual(await mentionsShown(comment.id), [])
    // No new notification; the earlier ones no longer quote the text.
    const notices = await mentionNotices()
    assert.lengthOf(notices, 2)
    for (const row of notices) assert.notInclude(row.body, 'النص الأول')
  })

  test('removing a mention on edit withdraws its pending delivery', async ({ assert }) => {
    const comment = await collaboration().comment('orders', orderId, admin, {
      body: 'النص الأول',
      mentions: [reader.id, viewer.id],
    })
    const notices = await db('notifications')
      .where('template_key', 'comment.mentioned')
      .select('id', 'user_id')
    await db('notifications').update({ mail_state: 'pending' })
    await db('notification_deliveries').insert(
      notices.map((row) => ({
        id: randomUUID(),
        notification_id: row.id,
        channel: 'whatsapp',
        state: 'pending',
      }))
    )
    await collaboration().editComment('orders', orderId, comment.id, admin, 'لسارة فقط', {
      mentions: [reader.id],
    })
    const mail = await db('notifications')
      .where('template_key', 'comment.mentioned')
      .orderBy('user_id')
      .select('user_id', 'mail_state')
    assert.deepEqual(
      mail.map((row) => ({ ...row, user_id: Number(row.user_id) })),
      [
        { user_id: reader.id, mail_state: 'pending' },
        { user_id: viewer.id, mail_state: 'skipped' },
      ]
    )
    const deliveries = await db('notification_deliveries as d')
      .join('notifications as n', 'n.id', 'd.notification_id')
      .orderBy('n.user_id')
      .select('n.user_id', 'd.state', 'd.error_category')
    assert.deepEqual(
      deliveries.map((row) => ({ ...row, user_id: Number(row.user_id) })),
      [
        { user_id: reader.id, state: 'pending', error_category: null },
        { user_id: viewer.id, state: 'skipped', error_category: 'withdrawn' },
      ]
    )
  })

  test('mentioning a user outside the record scope on edit is refused', async ({ assert }) => {
    const comment = await collaboration().comment('orders', orderId, admin, {
      body: 'النص الأول',
      mentions: [reader.id],
    })
    const error = await failure(() =>
      collaboration().editComment('orders', orderId, comment.id, admin, 'نص جديد', {
        mentions: [reader.id, outsider.id],
      })
    )
    assert.equal(error.status, 422)
    assert.equal(error.code, 'E_MENTION')
    const malformed = await failure(() =>
      collaboration().editComment('orders', orderId, comment.id, admin, 'نص جديد', {
        mentions: 'all',
      })
    )
    assert.equal(malformed.code, 'E_MENTION')
    // Nothing changed: the body, the mentions and the notifications stay as they were.
    const row = await db('comments').where('id', comment.id).first('body', 'edited_at')
    assert.equal(row.body, 'النص الأول')
    assert.isNull(row.edited_at)
    assert.deepEqual(await mentionRows(comment.id), [reader.id])
    assert.lengthOf(await mentionNotices(), 1)
  })

  test('only the author may change mentions', async ({ assert }) => {
    const comment = await collaboration().comment('orders', orderId, admin, { body: 'للمدير' })
    // Another reader editing the comment is told it does not exist, before any mention check.
    const error = await failure(() =>
      collaboration().editComment('orders', orderId, comment.id, reader, 'نص', {
        mentions: [outsider.id],
      })
    )
    assert.equal(error.status, 404)
    assert.deepEqual(await mentionRows(comment.id), [])
  })

  test('deleting the comment withdraws a mention added on edit', async ({ assert }) => {
    const comment = await collaboration().comment('orders', orderId, admin, { body: 'النص' })
    await collaboration().editComment('orders', orderId, comment.id, admin, 'نص سري', {
      mentions: [viewer.id],
    })
    await db('notifications').update({ mail_state: 'pending' })
    await collaboration().deleteComment('orders', orderId, comment.id, admin)
    const notices = await db('notifications')
      .where('template_key', 'comment.mentioned')
      .select('user_id', 'body', 'mail_state')
    assert.deepEqual(
      notices.map((row) => ({ ...row, user_id: Number(row.user_id) })),
      [
        {
          user_id: viewer.id,
          body: `في الطلبات «${title}»: ${DELETED_COMMENT_BODY}`,
          mail_state: 'skipped',
        },
      ]
    )
  })

  test('edits that add mentions keep to their transaction under pool pressure', async ({
    assert,
  }) => {
    const comments = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        collaboration().comment('orders', orderId, admin, { body: `تعليق ${index}` })
      )
    )
    const small = smallPool()
    try {
      const shared = new RecordCollaboration(small, new ResourceService(small, registry), loader)
      // Six edits on two connections: a check or title read off the transaction would wait
      // for a third connection and fail.
      const results = await Promise.allSettled(
        comments.map((comment, index) =>
          shared.editComment('orders', orderId, comment.id, admin, `معدّل ${index}`, {
            mentions: [reader.id, viewer.id],
          })
        )
      )
      assert.deepEqual(
        results.map((result) => (result.status === 'rejected' ? String(result.reason) : 'ok')),
        Array(6).fill('ok')
      )
      const notices = await mentionNotices()
      assert.lengthOf(notices, 12)
      for (const row of notices) assert.include(row.body, `في الطلبات «${title}»: معدّل`)
    } finally {
      await small.destroy()
    }
  })
})
