import { test } from '@japa/runner'
import { join } from 'node:path'
import db from '@adonisjs/lucid/services/db'
import {
  installSampleResources,
  removeSampleResources,
  screenshotDir,
  seedActor,
  type UiActor,
} from '#tests/helpers/ui_fixtures'

/**
 * #147, owner acceptance: "A shared view appears only to its audience; a user without the share
 * permission cannot publish one and is not offered the option." «حفظ العرض الحالي» opens a
 * Dialog; «مشترك» and its role and unit pickers appear only with `canShareViews` (ADR 065).
 */
const knex = () => db.connection().getWriteClient()
const list = '/resources/ui_samples'

test.group('Saved view audiences in the list', (group) => {
  let sharer: UiActor
  let reader: UiActor
  let chosen: UiActor
  let other: UiActor
  let chosenRole: string
  group.setup(async () => {
    sharer = await seedActor(
      ['view', 'update', 'share'].map((action) => ({ subject: 'ui_samples', action })),
      { fullName: 'ناشر العروض' }
    )
    // Same unit, so only the role tells the chosen reader from the other one.
    const readOnly = [{ subject: 'ui_samples', action: 'view' }]
    reader = await seedActor(readOnly, { orgUnitId: sharer.orgUnitId, fullName: 'قارئ بلا مشاركة' })
    chosen = await seedActor(readOnly, { orgUnitId: sharer.orgUnitId, fullName: 'قارئ الدور' })
    other = await seedActor(readOnly, { orgUnitId: sharer.orgUnitId, fullName: 'قارئ آخر' })
    const role = await knex()('roles').where('id', chosen.roleId).first()
    chosenRole = String(role.name)
    await installSampleResources()
    return () => removeSampleResources()
  })
  group.each.setup(async () => {
    await knex()('saved_views').del()
  })

  const openDialog = async (page: any) => {
    await page.getByRole('button', { name: 'حفظ العرض الحالي', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'حفظ العرض الحالي' })
    await dialog.waitFor()
    return dialog
  }

  test('a user without share is not offered «مشترك» and saves a private view', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(reader.user)
    const page = await visit(list)
    const dialog = await openDialog(page)
    await dialog.getByLabel('اسم العرض', { exact: true }).waitFor()
    assert.equal(await dialog.getByText('مشترك', { exact: true }).count(), 0)
    assert.equal(await dialog.getByRole('checkbox').count(), 0)
    // Untouched, it closes at once without asking about unsaved changes.
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await page.getByRole('alertdialog').count(), 0)

    const again = await openDialog(page)
    await again.getByLabel('اسم العرض', { exact: true }).fill('عرضي الخاص')
    await again.getByRole('button', { name: 'حفظ العرض', exact: true }).click()
    await again.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'عرضي الخاص', exact: true }).waitFor()
    const stored = await knex()('saved_views').where('user_id', reader.user.id).first()
    assert.isFalse(stored.shared)
  })

  test('a view shared with one role reaches that role only', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(sharer.user)
    const page = await visit(list)
    const dialog = await openDialog(page)
    await dialog.getByLabel('اسم العرض', { exact: true }).fill('عرض الدور')
    const shared = dialog.getByRole('checkbox', { name: 'مشترك', exact: true })
    await shared.click()
    await dialog
      .getByText(
        'إذا تركت القائمتين فارغتين، فسيظهر العرض لكل من يملك صلاحية الاطلاع على هذه السجلات.',
        { exact: true }
      )
      .waitFor()
    const roles = dialog.getByRole('button', { name: 'الأدوار', exact: true })
    // The pickers wait for GET …/views/audience, asked only once the view is shared.
    await dialog.getByText('اختر الأدوار', { exact: true }).waitFor()
    // The unit picker labels each unit by its path from the root.
    const units = dialog.getByRole('button', { name: 'الوحدات', exact: true })
    await units.click()
    const unit = await knex()('org_units').where('id', sharer.orgUnitId).first()
    await page.getByRole('option', { name: String(unit.name) }).waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor()

    await roles.click()
    await page.getByRole('combobox', { name: 'ابحث في الأدوار' }).fill(chosenRole)
    await page.getByRole('option', { name: chosenRole }).click()
    await page.keyboard.press('Escape')
    await page.getByRole('listbox').waitFor({ state: 'detached' })
    await dialog.getByText(chosenRole, { exact: true }).waitFor()
    await page.assertVisible(dialog.getByText('المختار: 1', { exact: true }))

    for (const mode of ['light', 'dark'] as const) {
      await page.evaluate(`document.documentElement.classList.toggle('dark', ${mode === 'dark'})`)
      // The theme's colour transitions finish before the picture is taken.
      await page.waitForFunction(() =>
        (globalThis as any).document
          .getAnimations()
          .every((animation: { playState: string }) => animation.playState !== 'running')
      )
      await page.screenshot({
        path: join(await screenshotDir(), `saved-view-dialog-${mode}.png`),
      })
    }
    await page.evaluate(`document.documentElement.classList.remove('dark')`)

    await dialog.getByRole('button', { name: 'حفظ العرض', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'عرض الدور', exact: true }).waitFor()
    const stored = await knex()('saved_views').where('user_id', sharer.user.id).first()
    assert.isTrue(stored.shared)
    assert.deepEqual(stored.audience_roles.map(Number), [chosen.roleId])
    assert.isNull(stored.audience_units)

    // A reader of the chosen role lists it; a reader of another role in the same unit does not.
    await browserContext.clearCookies()
    await browserContext.loginAs(chosen.user)
    const reached = await visit(list)
    await reached.getByRole('button', { name: 'عرض الدور · مشترك', exact: true }).waitFor()

    await browserContext.clearCookies()
    await browserContext.loginAs(other.user)
    const outside = await visit(list)
    await outside.getByText('العروض المحفوظة', { exact: true }).waitFor()
    await outside.getByText('لا عروض بعد', { exact: true }).waitFor()
    assert.equal(await outside.getByRole('button', { name: /عرض الدور/ }).count(), 0)
  })

  test('a long unit path stays inside the dialog and is found by any alef form', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const name = 'إدارة المشتريات والعقود والمستودعات المركزية في المنطقة الشرقية الكبرى'
    const parent = await knex()('org_units').where('id', sharer.orgUnitId).first()
    const [unit] = await knex()('org_units')
      .insert({
        name,
        type: parent.type,
        parent_id: parent.id,
        path: `${parent.path}.long_unit_path`,
      })
      .returning('id')
    try {
      await browserContext.loginAs(sharer.user)
      const page = await visit(list)
      for (const width of [375, 1440]) {
        await page.setViewportSize({ width, height: 812 })
        await page.goto(list)
        const dialog = await openDialog(page)
        await dialog.getByRole('checkbox', { name: 'مشترك', exact: true }).click()
        const units = dialog.getByRole('button', { name: 'الوحدات', exact: true })
        await dialog.getByText('اختر الوحدات', { exact: true }).waitFor()
        await units.click()
        // Written without the hamza, as people type it (#114).
        await page.getByRole('combobox', { name: 'ابحث في الوحدات' }).fill('ادارة المشتريات')
        await page.getByRole('option', { name }).click()
        await page.keyboard.press('Escape')
        await page.getByRole('listbox').waitFor({ state: 'detached' })
        const remove = dialog.getByRole('button', { name: /^إزالة .*إدارة المشتريات/ })
        await remove.waitFor()
        const frame = (await dialog.boundingBox())!
        for (const [part, control] of [
          ['remove button', remove],
          ['picker', units],
        ] as const) {
          const box = (await control.boundingBox())!
          assert.isAtLeast(box.x, frame.x, `${part} at ${width}`)
          assert.isAtMost(box.x + box.width, frame.x + frame.width, `${part} at ${width}`)
        }
        await page.screenshot({
          path: join(await screenshotDir(), `saved-view-long-unit-${width}.png`),
        })
      }
    } finally {
      await knex()('org_units').where('id', unit.id).del()
    }
  })

  test('re-saving a shared view under its name keeps its audience', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const [view] = await knex()('saved_views')
      .insert({
        user_id: sharer.user.id,
        resource: 'ui_samples',
        name: 'عرض محفوظ للدور',
        query: JSON.stringify({}),
        shared: true,
        audience_roles: [chosen.roleId],
      })
      .returning('id')
    await browserContext.loginAs(sharer.user)
    const page = await visit(list)
    const dialog = await openDialog(page)
    // Typing the name of an own view loads its sharing and audience into the dialog.
    await dialog.getByLabel('اسم العرض', { exact: true }).fill('عرض محفوظ للدور')
    assert.isTrue(await dialog.getByRole('checkbox', { name: 'مشترك', exact: true }).isChecked())
    await dialog.getByText(chosenRole, { exact: true }).waitFor()
    await page.assertVisible(dialog.getByText('المختار: 1', { exact: true }))
    // One list filled: the note about empty lists no longer applies.
    assert.equal(await dialog.getByText(/إذا تركت القائمتين فارغتين/).count(), 0)
    await dialog.getByRole('button', { name: 'حفظ العرض', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })

    const stored = await knex()('saved_views').where('id', view.id).first()
    assert.isTrue(stored.shared)
    assert.deepEqual(stored.audience_roles.map(Number), [chosen.roleId])
    assert.isNull(stored.audience_units)

    await browserContext.clearCookies()
    await browserContext.loginAs(other.user)
    const outside = await visit(list)
    await outside.getByText('لا عروض بعد', { exact: true }).waitFor()
    assert.equal(await outside.getByRole('button', { name: /عرض محفوظ للدور/ }).count(), 0)
  })
})
