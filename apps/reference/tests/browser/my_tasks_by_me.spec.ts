import { test } from '@japa/runner'
import { join } from 'node:path'
import { adula } from '#services/adula'
import {
  installSampleResources,
  removeSampleResources,
  screenshotDir,
  seedActor,
  type UiActor,
} from '#tests/helpers/ui_fixtures'

// #129: the assigner follows the tasks they assigned in «مهامي» → «أسندتها».
test.group('My tasks: assigned by me', (group) => {
  let assigner: UiActor
  let assignee: UiActor
  let id: number
  group.setup(async () => {
    assigner = await seedActor([{ subject: 'ui_samples', action: 'manage' }], {
      fullName: 'ريم المسندة',
      level: 0,
    })
    assignee = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
      orgUnitId: assigner.orgUnitId,
      fullName: 'خالد المنفذ',
      level: 0,
    })
    await installSampleResources()
    const saved = await adula().resources.save(
      'ui_samples',
      await adula().actors.load(assigner.user.id),
      { title: 'عينة المتابعة', orgUnitId: assigner.orgUnitId }
    )
    id = Number(saved.id)
    return () => removeSampleResources()
  })

  test('the assigner sees the closed task with its assignee, closing date and note', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const actor = await adula().actors.load(assigner.user.id)
    const closedTask = await adula().assignments.assign('ui_samples', id, actor, {
      assigneeId: assignee.user.id,
      title: 'مراجعة البنود',
    })
    await adula().assignments.assign('ui_samples', id, actor, {
      assigneeId: assignee.user.id,
      title: 'تحديث المرفقات',
    })
    await adula().assignments.complete(
      closedTask.id,
      await adula().actors.load(assignee.user.id),
      'done',
      { note: 'روجعت البنود كلها' }
    )

    await browserContext.loginAs(assigner.user)
    const page = await visit('/my-tasks')
    await page.getByRole('heading', { name: 'مهامي' }).waitFor()
    await page.getByRole('tab', { name: 'أسندتها' }).click()
    await page.waitForURL(/tab=by_me/)
    // The subtitle counts the user's own open items; on this tab it describes the list
    // instead of claiming «no open tasks» above the open tasks the user assigned.
    await page.getByText('المهام التي أسندتها إلى غيرك ومتابعة حالتها').waitFor()
    assert.equal(await page.getByText('لا مهام مفتوحة', { exact: true }).count(), 0)

    const closed = page.locator('li', { hasText: 'مراجعة البنود' })
    await closed.getByText('منجزة', { exact: true }).waitFor()
    // The assignee is named next to their picture (its initials sit in between).
    await closed.getByText('المكلف:').waitFor()
    await closed.getByText('خالد المنفذ').waitFor()
    await closed.getByText(/^أُغلقت /).waitFor()
    await closed.getByText('سبب الإغلاق: روجعت البنود كلها').waitFor()
    // An open task the user assigned can still be cancelled from here.
    const open = page.locator('li', { hasText: 'تحديث المرفقات' })
    await open.getByText('مفتوحة', { exact: true }).waitFor()
    await open.getByRole('button', { name: 'إلغاء المهمة' }).waitFor()
    await page.screenshot({ path: join(await screenshotDir(), 'my-tasks-by-me.png') })

    // Five tabs are wider than a phone: the row scrolls inside the page and shows the current
    // tab, instead of running off the screen.
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto('/my-tasks?tab=by_me')
    await page.getByRole('tab', { name: 'أسندتها' }).waitFor()
    const inView = () =>
      page.evaluate<boolean>(
        `(() => { const tab = document.querySelector('[role=tab][aria-selected=true]').getBoundingClientRect(); return tab.left >= -1 && tab.right <= innerWidth + 1 })()`
      )
    for (const started = Date.now(); !(await inView()) && Date.now() - started < 5_000;)
      await page.waitForTimeout(50)
    assert.isTrue(await inView(), 'the current tab is on screen')
    assert.isAtMost(await page.evaluate<number>('document.documentElement.scrollWidth'), 375)
    await page.screenshot({ path: join(await screenshotDir(), 'my-tasks-by-me-phone.png') })
  })
})
