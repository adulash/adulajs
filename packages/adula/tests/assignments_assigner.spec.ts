import { test } from '@japa/runner'
import { Assignments, ResourceService } from '../index.js'
import { admin, db, reader, registry, setup } from './helpers.js'
import {
  addUserProfileColumns,
  outsider as anOutsider,
  seedActor,
  viewer as aViewer,
} from './helpers/actors.js'

const outsider = anOutsider()
const viewer = aViewer()
const actors = new Map([admin, reader, outsider, viewer].map((actor) => [actor.id, actor]))

// #129: the assigner follows the tasks they assigned to others, open and closed.
test.group('Assignments assigned by me', (group) => {
  let orderId: number
  const service = () => new ResourceService(db, registry)
  const assignments = () => new Assignments(db, service(), { load: async (id) => actors.get(id)! })
  const byMe = (options: { status?: string; cursor?: string; limit?: number } = {}) =>
    assignments().mine(reader, { role: 'assigner', kind: 'task', status: 'all', ...options })

  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor(admin, { fullName: 'مدير النظام' })
    await seedActor(outsider, { email: 'outsider@example.test', fullName: 'خارجي' })
    await seedActor(viewer, { email: 'viewer@example.test', fullName: 'مشاهدة' })
    const saved = await service().save('orders', admin, { notes: 'طلب للإسناد', orgUnitId: 2 })
    orderId = Number(saved.id)
  })
  group.each.setup(async () => {
    await db('assignments').del()
    await db('notifications').del()
  })

  test('the assigner sees a task the assignee closed, with the assignee and the closing note', async ({
    assert,
  }) => {
    const created = await assignments().assign('orders', orderId, reader, {
      assigneeId: viewer.id,
      title: 'تدقيق الأسعار',
    })
    // The assignee's own list never showed it to the assigner before (#129).
    const before = await assignments().mine(reader, { status: 'done' })
    assert.lengthOf(before.data, 0)
    await assignments().complete(created.id, viewer, 'done', { note: 'تمت المراجعة' })

    const page = await byMe()
    assert.lengthOf(page.data, 1)
    const [task] = page.data
    assert.equal(task.id, created.id)
    assert.equal(task.status, 'done')
    assert.equal(task.assigneeId, viewer.id)
    assert.equal(task.assigneeName, 'مشاهدة')
    assert.equal(task.closeReason, 'تمت المراجعة')
    assert.isString(task.completedAt)
    assert.isFalse(task.canCancel)
    assert.isFalse(task.canComplete)
    assert.isNotNull(task.recordTitle)
    // The counts stay the user's own open items, not the tasks they assigned.
    assert.equal(page.open, 0)
  })

  test('the assigner view filters open and done, and lists only the user’s own manual tasks', async ({
    assert,
  }) => {
    const open = await assignments().assign('orders', orderId, reader, {
      assigneeId: viewer.id,
      title: 'مفتوحة',
    })
    const done = await assignments().assign('orders', orderId, reader, {
      assigneeId: viewer.id,
      title: 'منجزة',
    })
    await assignments().complete(done.id, viewer)
    // Someone else's assignment and a workflow approval the user submitted stay out.
    await assignments().assign('orders', orderId, admin, { assigneeId: viewer.id, title: 'غيري' })
    await assignments().create(db, {
      resource: 'orders',
      recordId: orderId,
      assigneeId: viewer.id,
      assignedBy: reader.id,
      title: 'موافقة',
      kind: 'approval',
      workflowRunId: '00000000-0000-4000-8000-000000000129',
      workflowStep: 'manager',
    })

    const all = await byMe()
    assert.deepEqual(
      all.data.map((task) => task.id),
      [done.id, open.id]
    )
    const openOnly = await byMe({ status: 'open' })
    assert.deepEqual(
      openOnly.data.map((task) => task.id),
      [open.id]
    )
    // An open task the user assigned can be cancelled from the list.
    assert.isTrue(openOnly.data[0].canCancel)
    const doneOnly = await byMe({ status: 'done' })
    assert.deepEqual(
      doneOnly.data.map((task) => task.id),
      [done.id]
    )
    // The default role is unchanged: the assignee's view.
    const assignee = await assignments().mine(viewer, { kind: 'task' })
    assert.lengthOf(assignee.data, 2)
    const assigner = await assignments().mine(reader, { kind: 'task' })
    assert.lengthOf(assigner.data, 0)
  })

  test('the assigner no longer sees a task on a record they lost access to', async ({ assert }) => {
    await assignments().assign('orders', orderId, reader, { assigneeId: viewer.id, title: 'مرئية' })
    const other = await service().save('orders', admin, { notes: 'منقول', orgUnitId: 2 })
    await assignments().assign('orders', Number(other.id), reader, {
      assigneeId: viewer.id,
      title: 'ستختفي',
    })
    const before = await byMe()
    assert.lengthOf(before.data, 2)
    await db('orders').where('id', Number(other.id)).update({ org_unit_id: 3 })
    const page = await byMe()
    assert.deepEqual(
      page.data.map((task) => task.title),
      ['مرئية']
    )
  })

  test('the assigner view pages with the same cursor', async ({ assert }) => {
    const ids: number[] = []
    for (const title of ['أولى', 'ثانية', 'ثالثة']) {
      const created = await assignments().assign('orders', orderId, reader, {
        assigneeId: viewer.id,
        title,
      })
      ids.push(created.id)
    }
    const first = await byMe({ limit: 2 })
    assert.deepEqual(
      first.data.map((task) => task.id),
      [ids[2], ids[1]]
    )
    assert.isString(first.nextCursor)
    const second = await byMe({ limit: 2, cursor: first.nextCursor! })
    assert.deepEqual(
      second.data.map((task) => task.id),
      [ids[0]]
    )
    assert.isNull(second.nextCursor)
  })
})
