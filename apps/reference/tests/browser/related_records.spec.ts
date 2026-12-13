import { test } from '@japa/runner'
import { join } from 'node:path'
import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import { screenshotDir, seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/**
 * Related records (ADR 060) in the record dialog: a supplier's dialog lists its newest
 * evaluations, a row opens its evaluation, «عرض الكل» opens the evaluations list filtered to
 * the supplier with a removable chip, and «إضافة سجل» opens the form linked to the supplier.
 * Light and dark, desktop and phone.
 */
test.group('Related records in the record dialog (ADR 060)', (group) => {
  let evaluator: UiActor
  let supplierId: number
  let supplierName: string
  const notes: string[] = []

  group.setup(async () => {
    evaluator = await seedActor(
      [
        { subject: 'supplier_evaluations', action: 'manage' },
        { subject: 'suppliers', action: 'view' },
      ],
      { fullName: 'مقيّم الموردين' }
    )
    supplierName = `مورد السجلات المرتبطة ${evaluator.user.id}`
    const saved = await adula().resources.systemSave(
      'suppliers',
      {
        code: 'SUP-0604',
        name: supplierName,
        commercialRegister: '1010654321',
        orgUnitId: evaluator.orgUnitId,
      },
      undefined,
      { actorId: evaluator.user.id }
    )
    supplierId = Number(saved.id)
    for (let index = 1; index <= 12; index++) {
      notes.push(`تقييم رقم ${index}`)
      await adula().resources.systemSave(
        'supplier_evaluations',
        { supplierId, evaluatedOn: new Date().toISOString().slice(0, 10), notes: notes.at(-1) },
        undefined,
        { actorId: evaluator.user.id }
      )
    }
  })

  group.teardown(async () => {
    await db.from('supplier_evaluations').where('supplier_id', supplierId).delete()
    await db.from('suppliers').where('id', supplierId).delete()
    await db
      .from('settings')
      .where({ key: 'preference.shell.theme', scope: 'user', scope_id: String(evaluator.user.id) })
      .delete()
  })

  const theme = (mode: 'light' | 'dark') =>
    db
      .table('settings')
      .insert({
        key: 'preference.shell.theme',
        scope: 'user',
        scope_id: String(evaluator.user.id),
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
      test(`the supplier dialog lists its newest evaluations (${mode}, ${size.name})`, async ({
        browserContext,
        visit,
        assert,
      }) => {
        await theme(mode)
        await browserContext.loginAs(evaluator.user)
        const page = await visit(`/resources/suppliers/${supplierId}`)
        await page.setViewportSize({ width: size.width, height: size.height })
        assert.equal(
          await page.evaluate<boolean>('document.documentElement.classList.contains("dark")'),
          mode === 'dark'
        )
        const dialog = page.getByRole('dialog')
        const section = dialog.getByRole('region', { name: 'التقييمات', exact: true })
        await section.waitFor()
        await page.assertVisible(section.getByText('أحدث 10 سجلات', { exact: true }))
        // Newest first, ten rows, the supplier column left out as it is the dialog's record.
        assert.equal(await section.locator('tbody tr').count(), 10)
        assert.equal(await section.getByRole('columnheader', { name: 'المورد' }).count(), 0)
        await section.scrollIntoViewIfNeeded()
        // The section stays inside the dialog: no horizontal overflow of the page.
        assert.isAtMost(
          await page.evaluate<number>('document.documentElement.scrollWidth'),
          size.width + 1
        )
        await page.screenshot({
          path: join(await screenshotDir(), `related-records-${size.name}-${mode}.png`),
        })
      })

  test('a row opens its evaluation, «عرض الكل» filters the list and the chip removes it', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await theme('light')
    await browserContext.loginAs(evaluator.user)
    const page = await visit(`/resources/suppliers/${supplierId}`)
    const section = page.getByRole('region', { name: 'التقييمات', exact: true })
    await section.waitFor()
    await section.locator('tbody tr').first().getByRole('link').click()
    await page.waitForURL(/\/resources\/supplier_evaluations\/\d+$/)
    await page.assertVisible(page.getByText(notes.at(-1)!, { exact: true }))

    await page.goBack()
    await section.waitFor()
    await section.getByRole('link', { name: 'عرض الكل', exact: true }).click()
    await page.waitForURL(/\/resources\/supplier_evaluations\?related/)
    const chips = page.getByRole('list', { name: 'التصفية المطبقة' })
    await page.assertVisible(chips.getByText(supplierName))
    await page.getByRole('row').nth(12).waitFor()
    assert.equal(await page.locator('tbody tr[data-row-id]').count(), 12)
    await chips.getByRole('button', { name: 'إزالة تصفية المورد', exact: true }).click()
    await page.waitForURL((url) => !url.search.includes('related'))
    assert.equal(await chips.count(), 0)
  })

  test('«إضافة سجل» saves and returns to the supplier over its list', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(evaluator.user)
    const page = await visit(`/resources/suppliers/${supplierId}`)
    const section = page.getByRole('region', { name: 'التقييمات', exact: true })
    await section.getByRole('link', { name: 'إضافة سجل', exact: true }).click()
    await page.waitForURL(/\/resources\/supplier_evaluations\/create\?.*return=related/)
    await page
      .getByRole('combobox', { name: 'المورد', exact: true })
      .getByText(supplierName)
      .waitFor()
    const note = `تقييم مضاف ${Date.now()}`
    await page.getByLabel('ملاحظات', { exact: true }).fill(note)
    await page.getByRole('button', { name: 'حفظ السجل', exact: true }).click()
    // The supplier's dialog opens over the suppliers list, its newest evaluation first.
    await page.waitForURL(new RegExp(`/resources/suppliers/${supplierId}$`))
    const created = await db
      .from('supplier_evaluations')
      .where({ supplier_id: supplierId, notes: note })
      .first()
    assert.exists(created)
    const reopened = page
      .getByRole('dialog')
      .getByRole('region', { name: 'التقييمات', exact: true })
    await reopened.waitFor()
    assert.equal(
      await reopened.locator('tbody tr').first().getByRole('link').getAttribute('href'),
      `/resources/supplier_evaluations/${created.id}`
    )
    // The suppliers list is mounted under the dialog (hidden from the accessibility tree
    // while the modal is open).
    assert.equal(await page.locator('h1', { hasText: 'الموردون' }).count(), 1)
    // Back returns to the form's page, not to another site.
    await page.goBack()
    assert.include(page.url(), '/resources/')
  })

  for (const address of ['https://evil.example/x', '//evil.example/x', '/resources/suppliers'])
    test(`a return address in the link is ignored (${address})`, async ({
      browserContext,
      visit,
      assert,
    }) => {
      await browserContext.loginAs(evaluator.user)
      const query = new URLSearchParams({
        'defaults[supplierId]': String(supplierId),
        'return': address,
      })
      const page = await visit(`/resources/supplier_evaluations/create?${query}`)
      await page
        .getByRole('combobox', { name: 'المورد', exact: true })
        .getByText(supplierName)
        .waitFor()
      await page.getByLabel('ملاحظات', { exact: true }).fill(`عنوان مرفوض ${Date.now()}`)
      await page.getByRole('button', { name: 'حفظ السجل', exact: true }).click()
      // The usual end of a create: the evaluations list on this origin, not the address.
      await page.waitForURL(/\/resources\/supplier_evaluations$/)
      assert.notInclude(page.url(), 'evil.example')
    })
})
