import { test } from '@japa/runner'
import { join } from 'node:path'
import db from '@adonisjs/lucid/services/db'
import { screenshotDir } from '#tests/helpers/ui_fixtures'
import { removeStaffUnits, seedStaffUnits } from '#tests/helpers/staff_units'

/**
 * Related columns in the generated list and details (ADR 062), the owner's case: a facility
 * manager reads the job title of the facility's employees and «غير متاح» for the others, in
 * the list and in the leave's details. Light and dark, desktop and phone.
 */
test.group('Related columns in the list and details (ADR 062)', (group) => {
  let seeded: Awaited<ReturnType<typeof seedStaffUnits>>
  group.setup(async () => {
    seeded = await seedStaffUnits()
  })
  group.teardown(async () => {
    await removeStaffUnits(seeded.employees)
    await db
      .from('settings')
      .where({ key: 'preference.shell.theme', scope: 'user' })
      .whereIn('scope_id', [String(seeded.facilityManager.user.id)])
      .delete()
  })

  const theme = (mode: 'light' | 'dark') =>
    db
      .table('settings')
      .insert({
        key: 'preference.shell.theme',
        scope: 'user',
        scope_id: String(seeded.facilityManager.user.id),
        value: JSON.stringify(mode),
      })
      .onConflict(['key', 'scope', 'scope_id'])
      .merge()

  const sizes = [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'mobile', width: 390, height: 844 },
  ] as const

  for (const mode of ['light', 'dark'] as const)
    for (const size of sizes)
      test(`the facility manager reads its employees' titles only (${mode}, ${size.name})`, async ({
        browserContext,
        visit,
        assert,
      }) => {
        await theme(mode)
        await browserContext.loginAs(seeded.facilityManager.user)
        const page = await visit('/resources/staff_leaves')
        await page.setViewportSize({ width: size.width, height: size.height })
        const header = page.getByRole('columnheader', { name: 'المسمى الوظيفي' })
        await header.waitFor()
        // The column follows its link, and offers no sort.
        const headers = await page.getByRole('columnheader').allInnerTexts()
        assert.equal(
          headers.findIndex((text) => text.includes('المسمى الوظيفي')),
          headers.findIndex((text) => text.includes('الموظف')) + 1
        )
        assert.equal(await header.getByRole('button').count(), 0)
        const cell = (text: string) => page.getByRole('cell', { name: text, exact: true })
        await cell('مسمى atFacility').waitFor()
        for (const hidden of ['مسمى atRegion', 'مسمى elsewhere', 'مسمى gone'])
          assert.equal(await cell(hidden).count(), 0, hidden)
        assert.isAtLeast(await cell('غير متاح').count(), 3)
        assert.isAtMost(
          await page.evaluate<number>('document.documentElement.scrollWidth'),
          size.width + 1
        )
        await page.screenshot({
          path: join(await screenshotDir(), `related-columns-${size.name}-${mode}.png`),
        })
      })

  test('the details show the value, or «غير متاح» for an employee out of reach', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await theme('light')
    await browserContext.loginAs(seeded.facilityManager.user)
    const leave = async (key: string) => {
      const row = await db
        .from('staff_leaves')
        .where('employee', seeded.employees[key])
        .select('id')
        .first()
      return Number(row.id)
    }
    const shown = await visit(`/resources/staff_leaves/${await leave('atFacility')}`)
    const dialog = shown.getByRole('dialog')
    await dialog.getByText('مسمى atFacility', { exact: true }).waitFor()
    assert.equal(await dialog.getByText('+966500000000').count(), 1)
    const hidden = await visit(`/resources/staff_leaves/${await leave('elsewhere')}`)
    const other = hidden.getByRole('dialog')
    await other.getByText('المسمى الوظيفي', { exact: true }).waitFor()
    // Both related columns read «غير متاح»; nothing of the employee reaches the page.
    assert.equal(await other.getByText('غير متاح', { exact: true }).count(), 2)
    assert.equal(await other.getByText('مسمى elsewhere').count(), 0)
  })
})
