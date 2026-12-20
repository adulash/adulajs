import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import {
  installSampleResources,
  removeSampleResources,
  seedActor,
  type UiActor,
} from '#tests/helpers/ui_fixtures'

const json = { Accept: 'application/json' }
const knex = () => db.connection().getWriteClient()

// #129: «مهامي» → «أسندتها» lists the tasks the user assigned to others, open and closed.
test.group('My tasks: assigned by me over HTTP', (group) => {
  let manager: UiActor
  let clerk: UiActor
  let outsider: UiActor
  let id: number
  group.setup(async () => {
    manager = await seedActor([{ subject: 'ui_samples', action: 'manage' }], {
      fullName: 'مديرة القسم',
      level: 0,
    })
    clerk = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
      orgUnitId: manager.orgUnitId,
      fullName: 'موظف المتابعة',
      level: 0,
    })
    outsider = await seedActor([{ subject: 'ui_samples', action: 'manage' }], {
      fullName: 'موظف من وحدة أخرى',
      level: 0,
    })
    await installSampleResources()
    const saved = await adula().resources.save(
      'ui_samples',
      await adula().actors.load(manager.user.id),
      { title: 'عينة المتابعة', orgUnitId: manager.orgUnitId }
    )
    id = Number(saved.id)
    return () => removeSampleResources()
  })
  group.each.setup(async () => {
    await knex()('assignments').del()
  })

  // Assigning over HTTP is covered by assignments.spec.ts; these tests follow the task.
  const assign = async (title: string) => {
    const created = await adula().assignments.assign(
      'ui_samples',
      id,
      await adula().actors.load(manager.user.id),
      { assigneeId: clerk.user.id, title }
    )
    return created.id
  }

  test('the assigner sees the task the assignee closed, with its closing note', async ({
    client,
    assert,
  }) => {
    const assignmentId = await assign('مراجعة العقد')
    const done = await client
      .post(`/my-tasks/${assignmentId}/complete`)
      .loginAs(clerk.user)
      .withCsrfToken()
      .headers(json)
      .json({ note: 'روجع العقد ووُقّع' })
    done.assertStatus(200)
    // The closed tab is the user's own work: it never listed what they assigned (#129).
    const closed = await client
      .get('/my-tasks')
      .qs({ tab: 'closed' })
      .loginAs(manager.user)
      .headers(json)
    assert.lengthOf(closed.body().data, 0)

    const page = await client
      .get('/my-tasks')
      .qs({ tab: 'by_me' })
      .loginAs(manager.user)
      .header('Accept', 'text/html')
      .withInertia()
    page.assertStatus(200)
    assert.equal(page.body().component, 'work/my_tasks')
    assert.equal(page.body().props.tab, 'by_me')
    const [task] = page.body().props.assignments.data
    assert.equal(task.id, assignmentId)
    assert.equal(task.status, 'done')
    assert.equal(task.assigneeName, 'موظف المتابعة')
    assert.equal(task.closeReason, 'روجع العقد ووُقّع')
    assert.isString(task.completedAt)
    assert.isFalse(task.canCancel)
    // The badge counts stay the manager's own open items.
    assert.equal(page.body().props.assignments.open, 0)

    // The assignee does not see it in their «أسندتها» tab.
    const other = await client
      .get('/my-tasks')
      .qs({ tab: 'by_me' })
      .loginAs(clerk.user)
      .headers(json)
    assert.lengthOf(other.body().data, 0)
  })

  test('an open task is cancelled from the tab, and lost access hides it', async ({
    client,
    assert,
  }) => {
    const assignmentId = await assign('تدقيق المرفقات')
    const list = async () => {
      const response = await client
        .get('/my-tasks')
        .qs({ tab: 'by_me' })
        .loginAs(manager.user)
        .headers(json)
      return response.body().data as { id: number; status: string; canCancel: boolean }[]
    }
    const [open] = await list()
    assert.deepEqual([open.id, open.status, open.canCancel], [assignmentId, 'open', true])

    // The record moves to another unit: the manager no longer sees its task.
    await knex()('ui_samples').where('id', id).update({ org_unit_id: outsider.orgUnitId })
    try {
      assert.lengthOf(await list(), 0)
    } finally {
      await knex()('ui_samples').where('id', id).update({ org_unit_id: manager.orgUnitId })
    }

    const cancelled = await client
      .post(`/my-tasks/${assignmentId}/cancel`)
      .loginAs(manager.user)
      .withCsrfToken()
      .headers(json)
      .json({ note: 'لم تعد مطلوبة' })
    cancelled.assertStatus(200)
    const [after] = await list()
    assert.deepEqual([after.status, after.canCancel], ['cancelled', false])
  })
})
