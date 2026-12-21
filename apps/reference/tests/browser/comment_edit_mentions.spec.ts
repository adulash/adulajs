import { test } from '@japa/runner'
import { join } from 'node:path'
import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import {
  installSampleResources,
  removeSampleResources,
  screenshotDir,
  seedActor,
  type UiActor,
} from '#tests/helpers/ui_fixtures'

// #125: the comment edit form keeps the comment's mentions and can add or remove one.
test.group('Editing a comment changes its mentions in the browser (#125)', (group) => {
  let owner: UiActor
  let first: UiActor
  let second: UiActor
  let id: number
  group.setup(async () => {
    owner = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'ليلى المحررة' })
    first = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
      orgUnitId: owner.orgUnitId,
      fullName: 'ماجد الأول',
      level: 0,
    })
    second = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
      orgUnitId: owner.orgUnitId,
      fullName: 'وعد الثانية',
      level: 0,
    })
    await installSampleResources()
    const actor = await adula().actors.load(owner.user.id)
    const saved = await adula().resources.save('ui_samples', actor, {
      title: 'عينة تعديل الإشارة',
      orgUnitId: owner.orgUnitId,
    })
    id = Number(saved.id)
    await adula().collaboration.comment('ui_samples', id, actor, {
      body: 'راجعوا العنوان',
      mentions: [first.user.id],
    })
    return () => removeSampleResources()
  })

  test('the edit form is pre-filled with the mentions and saves a new one', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(owner.user)
    const page = await visit(`/resources/ui_samples/${id}`)
    const panel = page.getByRole('region', { name: 'التعاون حول السجل' })
    await panel.getByText('إشارة إلى: ماجد الأول').waitFor()

    await panel.getByRole('button', { name: 'تعديل التعليق' }).click()
    const form = panel.locator('form', { has: page.getByLabel('نص التعليق المعدّل') })
    // The current mention is shown as a removable chip in the edit form.
    await form.getByRole('button', { name: 'إزالة الإشارة إلى ماجد الأول' }).waitFor()
    await form.getByLabel('نص التعليق المعدّل').fill('راجعي العنوان والكمية')
    await form.getByRole('button', { name: 'إشارة إلى زميل' }).click()
    await page.getByPlaceholder('ابحث بالاسم…').fill('وعد')
    await page.getByRole('option', { name: 'وعد الثانية' }).click()
    await form.getByRole('button', { name: 'إزالة الإشارة إلى وعد الثانية' }).waitFor()
    await page.screenshot({ path: join(await screenshotDir(), 'comment-edit-mentions.png') })
    await form.getByRole('button', { name: 'حفظ' }).click()
    await form.waitFor({ state: 'detached' })

    await panel.getByText('راجعي العنوان والكمية').waitFor()
    await panel.getByText('إشارة إلى: ماجد الأول، وعد الثانية').waitFor()
    const notified = await db
      .from('notifications')
      .where('template_key', 'comment.mentioned')
      .whereIn('user_id', [first.user.id, second.user.id])
      .select('user_id', 'body')
    // The first colleague keeps the one notification of the new comment; the second gets one.
    assert.deepEqual(
      notified.map((row) => Number(row.user_id)).sort(),
      [first.user.id, second.user.id].sort()
    )
    const added = notified.find((row) => Number(row.user_id) === second.user.id)!
    assert.include(added.body, 'راجعي العنوان والكمية')

    // Removing a chip and saving removes the mention.
    await panel.getByRole('button', { name: 'تعديل التعليق' }).click()
    await form.getByRole('button', { name: 'إزالة الإشارة إلى ماجد الأول' }).click()
    await form.getByRole('button', { name: 'حفظ' }).click()
    await form.waitFor({ state: 'detached' })
    await panel.getByText('إشارة إلى: وعد الثانية', { exact: true }).waitFor()
  })
})
