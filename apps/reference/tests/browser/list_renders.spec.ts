import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import { adula } from '#services/adula'
import {
  installSampleResources,
  removeSampleResources,
  seedActor,
  type UiActor,
} from '#tests/helpers/ui_fixtures'
import { COUNT_ROW_RENDERS, resetRowRenders, rowRenders } from '#tests/helpers/react_commits'

/**
 * The list under a record dialog stays still (#104): opening a record, switching its dialog
 * between the details and the form, saving and closing commit no render of the list's rows,
 * counted in React's own commits. Changing the list's query still renders them.
 */
test.group('List rows under record dialogs', (group) => {
  let admin: UiActor
  group.setup(async () => {
    admin = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'مدير الصفوف' })
    await installSampleResources()
    return () => removeSampleResources()
  })

  test('opening, switching and closing a record dialog renders no list row', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const runtime = adula()
    const actor = await runtime.actors.load(admin.user.id)
    const stamp = randomUUID().slice(0, 8)
    const ids: string[] = []
    for (let index = 1; index <= 60; index++) {
      const saved = await runtime.resources.save('ui_samples', actor, {
        orgUnitId: admin.orgUnitId,
        title: `عينة الصفوف ${index} ${stamp}`,
        quantity: index,
      })
      ids.push(String(saved.id))
    }
    await browserContext.addInitScript(COUNT_ROW_RENDERS)
    await browserContext.loginAs(admin.user)
    const page = await visit(`/resources/ui_samples?search=${stamp}&limit=60`)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.assertElementsCount('tbody tr[data-row-id]', 60)
    const listUrl = page.url()
    const id = ids[0]
    const details = page.getByRole('dialog', { name: 'تفاصيل · عينات الواجهة' })
    const form = page.getByRole('dialog', { name: 'تعديل عينة' })
    const quiet = async (step: string) => {
      const counted = await rowRenders(page)
      assert.isAbove(counted.commits, 0, `${step}: React committed`)
      assert.equal(
        counted.rows,
        0,
        `${step}: list rows rendered (${counted.components.join(', ')})`
      )
    }

    // Open a record's details.
    await resetRowRenders(page)
    await page.getByRole('link', { name: `عرض «عينة الصفوف 1 ${stamp}»`, exact: true }).click()
    await details.getByRole('button', { name: 'تعديل السجل', exact: true }).waitFor()
    await quiet('open')

    // Switch the dialog to the form.
    await resetRowRenders(page)
    await details.getByRole('button', { name: 'تعديل السجل', exact: true }).click()
    await form.getByLabel('العنوان', { exact: true }).waitFor()
    await quiet('switch to the form')

    // Back to the details through «إلغاء».
    await resetRowRenders(page)
    await form.getByRole('button', { name: 'إلغاء', exact: true }).click()
    await details.getByRole('button', { name: 'تعديل السجل', exact: true }).waitFor()
    await quiet('switch to the details')

    // Close.
    await resetRowRenders(page)
    await page.keyboard.press('Escape')
    await details.waitFor({ state: 'hidden' })
    await page.waitForURL(listUrl)
    await quiet('close')

    // Open the form straight from the row, save a change: the dialog shows the details.
    await resetRowRenders(page)
    await page.getByRole('link', { name: `تعديل «عينة الصفوف 1 ${stamp}»`, exact: true }).click()
    const title = form.getByLabel('العنوان', { exact: true })
    await title.waitFor()
    await title.fill(`عينة معدلة ${stamp}`)
    await form.getByRole('button', { name: 'حفظ السجل', exact: true }).click()
    await details.getByRole('button', { name: 'تعديل السجل', exact: true }).waitFor()
    await quiet('open the form and save')

    // Closing after a change refreshes the rows from the server, the changed one included.
    await page.keyboard.press('Escape')
    await details.waitFor({ state: 'hidden' })
    await page.waitForURL(listUrl)
    await page.assertVisible(
      page.locator(`tbody tr[data-row-id="${id}"]`).getByText(`عينة معدلة ${stamp}`)
    )

    // Control: changing the list's query renders its rows.
    await resetRowRenders(page)
    await page.getByRole('button', { name: 'الكمية', exact: true }).click()
    await page.waitForURL(/sort=quantity/)
    await page.assertElementsCount('tbody tr[data-row-id]', 60)
    const sorted = await rowRenders(page)
    assert.isAtLeast(sorted.rows, 50, 'sorting renders the rows')
  }).timeout(120_000)
})
