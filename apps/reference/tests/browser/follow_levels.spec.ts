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

// #126: the new-comment form respects an explicit unfollow, and a follower chooses a level.
test.group('Follow levels in the browser (#126)', (group) => {
  let owner: UiActor
  let id: number
  group.setup(async () => {
    owner = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'نوال المتابعة' })
    await installSampleResources()
    const actor = await adula().actors.load(owner.user.id)
    const saved = await adula().resources.save('ui_samples', actor, {
      title: 'عينة مستوى المتابعة',
      orgUnitId: owner.orgUnitId,
    })
    id = Number(saved.id)
    return () => removeSampleResources()
  })

  const level = async () => {
    const row = await db
      .from('followers')
      .where({ resource: 'ui_samples', record_id: id, user_id: owner.user.id })
      .select('level')
      .first()
    return row ? String(row.level) : null
  }

  test('a comment after unfollowing keeps the record unfollowed', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(owner.user)
    const page = await visit(`/resources/ui_samples/${id}`)
    const panel = page.getByRole('region', { name: 'التعاون حول السجل' })
    // Comment text is read from the thread only: the composer can still hold a posted text.
    const thread = panel.locator('ol > li')
    const box = panel.getByRole('checkbox', { name: 'تابع السجل' })
    // Never followed: the box is checked, so the first comment follows the record.
    assert.equal(await box.getAttribute('aria-checked'), 'true')

    await panel.getByRole('button', { name: 'متابعة السجل' }).click()
    const levelPicker = panel.getByRole('combobox', { name: 'مستوى المتابعة' })
    await levelPicker.waitFor()
    await levelPicker.click()
    await page.getByRole('option', { name: 'الإشارات فقط' }).click()
    await panel
      .getByRole('combobox', { name: 'مستوى المتابعة' })
      .getByText('الإشارات فقط')
      .waitFor()
    assert.equal(await level(), 'mentions')
    await page.screenshot({ path: join(await screenshotDir(), 'follow-levels.png') })
    // While following at a level the form offers no box, and a comment keeps the level.
    assert.equal(await box.count(), 0)
    await panel.getByLabel('تعليق جديد').fill('ملاحظة مع متابعة الإشارات')
    await panel.getByRole('button', { name: 'إضافة تعليق' }).click()
    await thread.getByText('ملاحظة مع متابعة الإشارات').waitFor()
    assert.equal(await level(), 'mentions')
    assert.equal(await box.count(), 0)

    await panel.getByRole('button', { name: 'إلغاء المتابعة' }).click()
    await panel.getByRole('button', { name: 'متابعة السجل' }).waitFor()
    assert.equal(await level(), 'none')
    // After an explicit unfollow the box starts unchecked.
    assert.equal(await box.getAttribute('aria-checked'), 'false')

    await panel.getByLabel('تعليق جديد').fill('ملاحظة دون متابعة')
    await panel.getByRole('button', { name: 'إضافة تعليق' }).click()
    await thread.getByText('ملاحظة دون متابعة').waitFor()
    await panel.getByRole('button', { name: 'متابعة السجل' }).waitFor()
    assert.equal(await level(), 'none')

    // Checking the box follows the record again with the next comment.
    await box.click()
    await panel.getByLabel('تعليق جديد').fill('أتابع من جديد')
    await panel.getByRole('button', { name: 'إضافة تعليق' }).click()
    await panel.getByRole('button', { name: 'إلغاء المتابعة' }).waitFor()
    assert.equal(await level(), 'all')
    await panel.getByRole('combobox', { name: 'مستوى المتابعة' }).getByText('كل النشاط').waitFor()
    // Following again, the box is gone from the form.
    assert.equal(await box.count(), 0)
  })
})
