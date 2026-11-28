import { test } from '@japa/runner'
import { join } from 'node:path'
import db from '@adonisjs/lucid/services/db'
import adulaConfig from '#config/adula'
import { adula } from '#services/adula'
import { screenshotDir, seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

// The server tsconfig omits the DOM lib; this runs inside the page through evaluate().
type Cell = { getAttribute(name: string): string | null }

/** A calendar day in the system time zone, `days` after today. */
function systemDay(days = 0) {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: adulaConfig.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
  return new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

/**
 * #115 in the generated form: an evaluation opens dated today, on the evaluator's only
 * supplier; the date picker offers no day after today, and a typed future date comes back
 * from the server as an error under the field.
 */
test.group('Per-request defaults and date limits in the form (#115)', (group) => {
  let evaluator: UiActor
  let supplierName: string
  group.setup(async () => {
    evaluator = await seedActor(
      [
        { subject: 'supplier_evaluations', action: 'manage' },
        { subject: 'suppliers', action: 'view' },
      ],
      { fullName: 'مقيّم الموردين' }
    )
    supplierName = `مورد التقييم ${evaluator.user.id}`
    await adula().resources.systemSave(
      'suppliers',
      {
        code: 'SUP-0115',
        name: supplierName,
        commercialRegister: '1010123456',
        orgUnitId: evaluator.orgUnitId,
      },
      undefined,
      { actorId: evaluator.user.id }
    )
  })

  test('the form starts on today and the only supplier, and refuses a future date', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(evaluator.user)
    const page = await visit('/resources/supplier_evaluations/create')
    await page.getByRole('heading', { name: 'إضافة تقييم مورد', exact: true }).waitFor()
    const date = page.getByLabel('تاريخ التقييم', { exact: true })
    assert.equal(await date.inputValue(), systemDay())
    assert.equal(
      await page.getByLabel('موعد المراجعة التالية', { exact: true }).inputValue(),
      systemDay(90)
    )
    await page
      .getByRole('combobox', { name: 'المورد', exact: true })
      .getByText(supplierName)
      .waitFor()

    // The picker disables every day after today and keeps today selectable.
    await page.getByRole('button', { name: 'التقويم: تاريخ التقييم', exact: true }).click()
    const cells = page.locator('[data-slot="popover-content"] td[data-day]')
    await cells.first().waitFor()
    const days = await cells.evaluateAll((elements: Cell[]) =>
      elements.map((cell) => ({
        day: cell.getAttribute('data-day')!,
        disabled: cell.getAttribute('data-disabled') === 'true',
      }))
    )
    const today = systemDay()
    assert.isFalse(days.find((cell) => cell.day === today)?.disabled ?? true, 'today is offered')
    for (const cell of days)
      assert.equal(cell.disabled, cell.day > today, `${cell.day} disabled after ${today} only`)
    const shots = await screenshotDir()
    await page
      .locator('[data-slot="popover-content"]')
      .screenshot({ path: join(shots, 'dynamic-defaults-date-picker.png') })
    await page.keyboard.press('Escape')

    // A typed future date is refused by the server and shown under the field.
    await date.fill(systemDay(1))
    await page.getByRole('button', { name: 'حفظ السجل', exact: true }).click()
    const readable = new Intl.DateTimeFormat('ar-u-ca-gregory-nu-latn', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(`${today}T00:00:00Z`))
    await page.getByText(`يجب ألا يتجاوز التاريخ ${readable}`, { exact: true }).waitFor()
    assert.equal(await date.getAttribute('aria-invalid'), 'true')
    const unsaved = await db
      .from('supplier_evaluations')
      .where('org_unit_id', evaluator.orgUnitId)
      .select('id')
    assert.lengthOf(unsaved, 0)

    await date.fill(today)
    await page.getByRole('button', { name: 'حفظ السجل', exact: true }).click()
    await page.getByText('تمت إضافة تقييم مورد').first().waitFor()
    const stored = await db
      .from('supplier_evaluations')
      .where('org_unit_id', evaluator.orgUnitId)
      .select('evaluated_on', 'next_review_on')
    assert.lengthOf(stored, 1)

    // On edit, a review day that has passed stays selectable: the server keeps it unchanged,
    // while the other past days stay disabled.
    const [row] = await db
      .from('supplier_evaluations')
      .where('org_unit_id', evaluator.orgUnitId)
      .select('id')
    const passed = systemDay(-5)
    await db.from('supplier_evaluations').where('id', row.id).update({ next_review_on: passed })
    const edit = await visit(`/resources/supplier_evaluations/${row.id}/edit`)
    const review = edit.getByLabel('موعد المراجعة التالية', { exact: true })
    await review.waitFor()
    assert.equal(await review.inputValue(), passed)
    await edit.getByRole('button', { name: 'التقويم: موعد المراجعة التالية', exact: true }).click()
    const reviewCells = edit.locator('[data-slot="popover-content"] td[data-day]')
    await reviewCells.first().waitFor()
    const reviewDays = await reviewCells.evaluateAll((elements: Cell[]) =>
      elements.map((cell) => ({
        day: cell.getAttribute('data-day')!,
        disabled: cell.getAttribute('data-disabled') === 'true',
      }))
    )
    for (const cell of reviewDays)
      assert.equal(
        cell.disabled,
        cell.day < today && cell.day !== passed,
        `${cell.day}: only past days other than the stored ${passed} are disabled`
      )
  })
})
