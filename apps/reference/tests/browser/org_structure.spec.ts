import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import { OrgUnitsAdmin } from 'adula'
import { adula } from '#services/adula'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

const knex = () => db.connection().getWriteClient()

/**
 * The structure screen for a regional manager (ADR 057 §5): opened from the sidebar, it shows
 * the region's subtree and offers only the actions the grandparent rule allows there.
 */
test.group('The structure screen follows the grandparent rule', (group) => {
  let regional: UiActor
  const names = {} as Record<'region' | 'facility' | 'clinic', string>
  group.setup(async () => {
    const tag = randomUUID().slice(0, 6)
    const admin = await seedActor([{ subject: 'all', action: 'manage' }], {
      fullName: 'مدير الهيكل',
    })
    const units = new OrgUnitsAdmin(knex(), adula().registry)
    names.region = `منطقة ${tag}`
    names.facility = `منشأة ${tag}`
    names.clinic = `عيادة ${tag}`
    const region = await units.create(admin.user.id, {
      parentId: admin.orgUnitId,
      name: names.region,
      type: 'region',
    })
    const facility = await units.create(admin.user.id, {
      parentId: region.id,
      name: names.facility,
      type: 'facility',
    })
    await units.create(admin.user.id, {
      parentId: facility.id,
      name: names.clinic,
      type: 'clinic',
    })
    regional = await seedActor(
      [
        { subject: 'core.org_units', action: 'create' },
        { subject: 'core.org_units', action: 'rename' },
      ],
      { fullName: 'مدير المنطقة', orgUnitId: region.id }
    )
    // The role acts at the region, not deployment-wide.
    await knex()('user_roles').where('role_id', regional.roleId).update({ org_unit_id: region.id })
  })

  test('a regional manager sees only the actions the rule allows', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(regional.user)
    const page = await visit('/')
    await page.getByRole('link', { name: 'الهيكل التنظيمي' }).click()
    await page.getByRole('heading', { name: 'الهيكل التنظيمي', level: 1 }).waitFor()
    // Units directly under the region belong to the region's grandparent: nothing offered.
    await page.getByRole('link', { name: names.facility }).waitFor()
    assert.equal(
      await page.getByRole('button', { name: `إعادة تسمية ${names.facility}` }).count(),
      0
    )
    assert.equal(await page.getByRole('button', { name: `نقل ${names.facility}` }).count(), 0)
    assert.equal(
      await page.getByRole('button', { name: `إضافة وحدة فرعية تحت ${names.region}` }).count(),
      0
    )
    // Two levels below the region: create under the facility, rename the clinic, nothing else.
    await page.getByRole('button', { name: `إضافة وحدة فرعية تحت ${names.facility}` }).waitFor()
    assert.equal(await page.getByRole('button', { name: `حذف ${names.clinic}` }).count(), 0)
    assert.equal(await page.getByRole('button', { name: `رمز ${names.clinic}` }).count(), 0)
    await page.getByRole('button', { name: `إعادة تسمية ${names.clinic}` }).click()
    const dialog = page.getByRole('dialog', { name: `إعادة تسمية ${names.clinic}` })
    await dialog.getByLabel('الاسم الجديد').fill(`${names.clinic} الرئيسة`)
    await dialog.getByRole('button', { name: 'حفظ' }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.getByRole('link', { name: `${names.clinic} الرئيسة` }).waitFor()
  })
})
