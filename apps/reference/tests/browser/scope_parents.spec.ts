import { test } from '@japa/runner'
import { join } from 'node:path'
import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import { screenshotDir, seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/**
 * #132 in the generated form: a supplier visit takes its unit from the supplier, so the
 * create form has no «الوحدة التنظيمية» field, and saving it with a supplier stores the visit
 * in the supplier's unit.
 */
test.group('Optional scope parents in the form (#132)', (group) => {
  let manager: UiActor
  let supplierName: string
  let supplierId: number
  let branchId: number
  group.setup(async () => {
    manager = await seedActor(
      [
        { subject: 'supplier_visits', action: 'manage' },
        { subject: 'suppliers', action: 'view' },
        { subject: 'suppliers', action: 'create' },
        { subject: 'supply_categories', action: 'view' },
      ],
      { fullName: 'منسق الزيارات' }
    )
    // The supplier lives in a branch below the coordinator's unit, so the visit's unit can
    // only come from the supplier.
    const root = await db.from('org_units').where('id', manager.orgUnitId).select('path').first()
    const [branch] = await db
      .table('org_units')
      .insert({
        name: 'فرع الزيارات',
        type: 'branch',
        parent_id: manager.orgUnitId,
        path: `${root.path}.visits`,
      })
      .returning('id')
    branchId = Number(branch.id ?? branch)
    supplierName = `مورد الزيارة ${manager.user.id}`
    const supplier = await adula().resources.systemSave(
      'suppliers',
      {
        code: 'SUP-0132',
        name: supplierName,
        commercialRegister: '1010132132',
        orgUnitId: branchId,
      },
      undefined,
      { actorId: manager.user.id }
    )
    supplierId = Number(supplier.id)
  })

  test('the create form has no unit picker and saves in the supplier unit', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(manager.user)
    // Control: a supplier chooses its own unit, so its form shows the picker this test
    // expects to be absent from the visit form.
    const control = await visit('/resources/suppliers/create')
    await control.getByRole('heading', { name: 'إضافة مورد', exact: true }).waitFor()
    await control.getByLabel('الوحدة التنظيمية').first().waitFor()

    const page = await visit('/resources/supplier_visits/create')
    await page.getByRole('heading', { name: 'إضافة زيارة مورد', exact: true }).waitFor()
    const supplier = page.getByRole('combobox', { name: 'المورد', exact: true })
    await supplier.waitFor()
    assert.equal(await page.getByText('الوحدة التنظيمية', { exact: true }).count(), 0)
    assert.equal(await page.getByLabel('الوحدة التنظيمية').count(), 0)

    await supplier.click()
    await page.getByRole('option', { name: supplierName }).click()
    await page.getByLabel('الغرض من الزيارة', { exact: true }).fill('مراجعة جودة التوريد')
    const shots = await screenshotDir()
    await page.screenshot({ path: join(shots, 'scope-parents-visit-form.png') })
    await page.getByRole('button', { name: 'حفظ السجل', exact: true }).click()
    await page.getByText('تمت إضافة زيارة مورد').first().waitFor()

    const stored = await db
      .from('supplier_visits')
      .where('supplier_id', supplierId)
      .select('purpose', 'org_unit_id')
    assert.lengthOf(stored, 1)
    assert.equal(stored[0].purpose, 'مراجعة جودة التوريد')
    assert.equal(Number(stored[0].org_unit_id), branchId)
  })
})
