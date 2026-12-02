import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { notify } from 'adula'
import { adula } from '#services/adula'
import {
  installSampleResources,
  removeSampleResources,
  seedActor,
  type UiActor,
} from '#tests/helpers/ui_fixtures'

const knex = () => db.connection().getWriteClient()

test.group('Notifications lead to their source and back', (group) => {
  let manager: UiActor
  let clerk: UiActor
  let id: number
  group.setup(async () => {
    manager = await seedActor([{ subject: 'ui_samples', action: 'manage' }], {
      fullName: 'مدير الإشعارات',
      level: 0,
    })
    clerk = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
      orgUnitId: manager.orgUnitId,
      fullName: 'موظف الإشعارات',
      level: 0,
    })
    await installSampleResources()
    const saved = await adula().resources.save(
      'ui_samples',
      await adula().actors.load(manager.user.id),
      { title: 'عينة الإشعارات', orgUnitId: manager.orgUnitId }
    )
    id = Number(saved.id)
    return () => removeSampleResources()
  })
  group.each.setup(async () => {
    await knex()('notifications').where('user_id', clerk.user.id).del()
  })

  test('a task notification opens the task in my tasks; the back link returns to the list', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const task = await adula().assignments.assign(
      'ui_samples',
      id,
      await adula().actors.load(manager.user.id),
      { assigneeId: clerk.user.id, title: 'مراجعة عينة الإشعارات' }
    )
    await browserContext.loginAs(clerk.user)
    const page = await visit('/notifications')
    // The whole row is the link: a click away from the title opens it too.
    const row = page.getByTestId('notification').filter({ hasText: 'مهمة جديدة مسندة إليك' })
    await row.click({ position: { x: 12, y: 12 } })
    await page.waitForURL(
      (url) =>
        url.pathname === '/my-tasks' &&
        url.searchParams.get('task') === String(task.id) &&
        url.searchParams.get('return') === 'notifications'
    )
    const focused = page.locator(`[data-task-id="${task.id}"]`)
    await focused.waitFor()
    assert.equal(await focused.getAttribute('aria-current'), 'true')
    await page.getByTestId('back-to-notifications').click()
    await page.waitForURL((url) => url.pathname === '/notifications')
    // Opened, it is read: no «تعيين كمقروء» on its row.
    const opened = page.getByTestId('notification').filter({ hasText: 'مهمة جديدة مسندة إليك' })
    await opened.waitFor()
    assert.equal(await opened.getByRole('button', { name: 'تعيين كمقروء' }).count(), 0)
  })

  test('a record opened from its notification closes back into the notifications', async ({
    browserContext,
    visit,
  }) => {
    await notify(knex(), clerk.user.id, 'تحديث على العينة', 'افتحه', {
      resource: 'ui_samples',
      recordId: id,
    })
    const [row] = await knex()('notifications')
      .where({ user_id: clerk.user.id, title: 'تحديث على العينة' })
      .select('id')
    await browserContext.loginAs(clerk.user)
    // A new tab or an e-mail opens the address directly, with no list behind the record.
    const page = await visit(`/notifications/${row.id}/open`)
    await page.waitForURL(
      (url) =>
        url.pathname === `/resources/ui_samples/${id}` &&
        url.searchParams.get('return') === 'notifications'
    )
    await page.getByRole('dialog').waitFor()
    await page.keyboard.press('Escape')
    await page.waitForURL((url) => url.pathname === '/notifications')
    await page.getByRole('heading', { name: 'الإشعارات', level: 1 }).waitFor()
  })
})
