import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import knex, { type Knex } from 'knex'
import { Assignments, RecordCollaboration, ResourceService } from '../index.js'
import type { Actor } from '../index.js'
import { DELETED_COMMENT_BODY } from '../src/database/schema.js'
import { admin, db, reader, registry, setup, testConnection } from './helpers.js'
import { addUserProfileColumns, seedActor, viewer as aViewer } from './helpers/actors.js'

/** Reads orders in unit 1.2. */
const viewer = aViewer()
/** Reads unit 1.2 orders, but only their total and status: never a field that names one. */
const restricted: Actor = {
  id: 6,
  orgPaths: ['1.2'],
  permissionLevel: 1,
  rules: [{ subject: 'orders', action: 'view', fields: ['total', 'status'] }],
}
const actors = new Map([admin, reader, viewer, restricted].map((actor) => [actor.id, actor]))
const loader = { load: async (id: number) => actors.get(id)! }

/** Two connections, three-second wait: a read off the held transaction fails here. */
function smallPool(): Knex {
  return knex({
    client: 'pg',
    connection: testConnection,
    pool: { min: 0, max: 2 },
    acquireConnectionTimeout: 3000,
    searchPath: ['adula_test', 'public'],
  })
}

// #120: comment, mention, record-changed and assignment notifications name the record by
// the title each recipient may read, and keep it when a comment is edited or deleted.
test.group('Collaboration notifications name the record (#120)', (group) => {
  let orderId: number
  let title: string
  const service = () => new ResourceService(db, registry)
  const collaboration = () => new RecordCollaboration(db, service(), loader)
  const assignments = () => new Assignments(db, service(), loader)

  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor(admin, { fullName: 'مدير النظام' })
    await seedActor(reader, { fullName: 'سارة القارئة' })
    await seedActor(viewer, { email: 'viewer@example.test', fullName: 'منى المتابعة' })
    await seedActor(restricted, { email: 'restricted@example.test', fullName: 'قارئ محدود' })
    const saved = await service().save('orders', admin, { notes: 'عقد الصيانة', orgUnitId: 2 })
    orderId = Number(saved.id)
    const titles = await service().titles('orders', [orderId], viewer)
    title = titles.get(orderId)!
    if (!title?.includes('عقد الصيانة')) throw new Error(`Unexpected title ${title}`)
  })
  group.each.setup(async () => {
    await db('comment_mentions').del()
    await db('notification_deliveries').del()
    await db('notifications').del()
    await db('comments').del()
    await db('followers').del()
    await db('assignments').del()
  })

  async function noticesOf(key: string) {
    return db('notifications')
      .where('template_key', key)
      .orderBy('user_id')
      .select('user_id', 'title', 'body')
  }

  test('a comment names the record by title for each follower and mention', async ({ assert }) => {
    await collaboration().follow('orders', orderId, viewer, true)
    await collaboration().follow('orders', orderId, restricted, true)
    await collaboration().comment('orders', orderId, admin, {
      body: 'راجعوا البند الثالث',
      mentions: [reader.id],
    })
    assert.deepEqual(await noticesOf('comment.mentioned'), [
      {
        user_id: reader.id,
        title: 'أشار إليك مدير النظام',
        body: `في الطلبات «${title}»: راجعوا البند الثالث`,
      },
    ])
    assert.deepEqual(await noticesOf('comment.created'), [
      {
        user_id: viewer.id,
        title: `تعليق جديد على الطلبات «${title}»`,
        body: 'مدير النظام: راجعوا البند الثالث',
      },
      // A follower who may view the record but no field that names it reads its id.
      {
        user_id: restricted.id,
        title: `تعليق جديد على الطلبات #${orderId}`,
        body: 'مدير النظام: راجعوا البند الثالث',
      },
    ])
  })

  test('an edited or deleted comment keeps the title in its notifications', async ({ assert }) => {
    await collaboration().follow('orders', orderId, viewer, true)
    await collaboration().follow('orders', orderId, restricted, true)
    const comment = await collaboration().comment('orders', orderId, admin, {
      body: 'النص الأول',
      mentions: [reader.id],
    })
    await collaboration().editComment('orders', orderId, comment.id, admin, 'النص المعدّل')
    const edited = [
      ...(await noticesOf('comment.mentioned')),
      ...(await noticesOf('comment.created')),
    ]
    assert.deepEqual(
      edited.map((row) => [row.user_id, row.title]),
      [
        [reader.id, 'أشار إليك مدير النظام'],
        [viewer.id, `تعليق جديد على الطلبات «${title}»`],
        [restricted.id, `تعليق جديد على الطلبات #${orderId}`],
      ]
    )
    assert.include(edited[0].body, `في الطلبات «${title}»: `)
    for (const row of edited) assert.notInclude(row.body, 'النص')

    await collaboration().deleteComment('orders', orderId, comment.id, admin)
    const deleted = [
      ...(await noticesOf('comment.mentioned')),
      ...(await noticesOf('comment.created')),
    ]
    assert.deepEqual(deleted, [
      {
        user_id: reader.id,
        title: 'أشار إليك مدير النظام',
        body: `في الطلبات «${title}»: ${DELETED_COMMENT_BODY}`,
      },
      {
        user_id: viewer.id,
        title: `تعليق جديد على الطلبات «${title}»`,
        body: `مدير النظام: ${DELETED_COMMENT_BODY}`,
      },
      {
        user_id: restricted.id,
        title: `تعليق جديد على الطلبات #${orderId}`,
        body: `مدير النظام: ${DELETED_COMMENT_BODY}`,
      },
    ])
  })

  test('record changes name the record by title; a deleted record by its id', async ({
    assert,
  }) => {
    await collaboration().follow('orders', orderId, viewer, true)
    await collaboration().follow('orders', orderId, restricted, true)
    for (const event of ['updated', 'deleted']) {
      const listener = collaboration().followerListener('orders', 'orders', event)
      await db.transaction((trx) =>
        listener.handle(
          { id: randomUUID(), event: listener.event, payload: { id: orderId, actorId: admin.id } },
          trx
        )
      )
    }
    const notices = await db('notifications')
      .where('template_key', 'record.changed')
      .orderBy('id')
      .select('user_id', 'title')
    assert.sameDeepMembers(notices, [
      { user_id: viewer.id, title: `تم تعديل الطلبات «${title}»` },
      { user_id: restricted.id, title: `تم تعديل الطلبات #${orderId}` },
      { user_id: viewer.id, title: `تم حذف الطلبات #${orderId}` },
      { user_id: restricted.id, title: `تم حذف الطلبات #${orderId}` },
    ])
  })

  test('assignment notices name the record for the assignee and the assigner', async ({
    assert,
  }) => {
    const done = await assignments().assign('orders', orderId, admin, {
      assigneeId: viewer.id,
      title: 'مراجعة البنود',
    })
    const cancelled = await assignments().assign('orders', orderId, admin, {
      assigneeId: restricted.id,
      title: 'تدقيق المبلغ',
    })
    assert.deepEqual(await noticesOf('assignment.created'), [
      {
        user_id: viewer.id,
        title: 'مهمة جديدة مسندة إليك',
        body: `مراجعة البنود — الطلبات «${title}»`,
      },
      {
        user_id: restricted.id,
        title: 'مهمة جديدة مسندة إليك',
        body: `تدقيق المبلغ — الطلبات #${orderId}`,
      },
    ])
    await assignments().complete(done.id, viewer)
    await assignments().complete(cancelled.id, admin, 'cancelled')
    assert.deepEqual(await noticesOf('assignment.done'), [
      {
        user_id: admin.id,
        title: 'أُنجزت مهمة أسندتها',
        body: `مراجعة البنود — الطلبات «${title}»`,
      },
    ])
    assert.deepEqual(await noticesOf('assignment.cancelled'), [
      {
        user_id: restricted.id,
        title: 'أُلغيت مهمة مسندة إليك',
        body: `تدقيق المبلغ — الطلبات #${orderId}`,
      },
    ])
  })

  test('assignments name the record on their transaction under pool pressure', async ({
    assert,
  }) => {
    const small = smallPool()
    try {
      const shared = new Assignments(small, new ResourceService(small, registry), loader)
      // Six assignments and their closings on two connections: a title read off the
      // transaction would wait for a third connection and fail.
      const created = await Promise.allSettled(
        Array.from({ length: 6 }, (_, index) =>
          shared.assign('orders', orderId, admin, {
            assigneeId: viewer.id,
            title: `مهمة متزامنة ${index}`,
          })
        )
      )
      assert.deepEqual(
        created.map((result) => (result.status === 'rejected' ? String(result.reason) : 'ok')),
        Array(6).fill('ok')
      )
      const ids = created.map((result) => (result.status === 'fulfilled' ? result.value.id : 0))
      const closed = await Promise.allSettled(ids.map((id) => shared.complete(id, viewer)))
      assert.deepEqual(
        closed.map((result) => (result.status === 'rejected' ? String(result.reason) : 'ok')),
        Array(6).fill('ok')
      )
      const bodies = await db('notifications')
        .whereIn('template_key', ['assignment.created', 'assignment.done'])
        .pluck('body')
      assert.lengthOf(bodies, 12)
      for (const body of bodies) assert.include(body, `— الطلبات «${title}»`)
    } finally {
      await small.destroy()
    }
  })
})
