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

/**
 * Owner's decision 1b on the screen: a unit outside the mover's memberships is never offered a
 * target inside them, while a move that keeps or narrows the scope is offered.
 */
test.group('The structure screen offers only moves the server accepts', (group) => {
  let mover: UiActor
  const names = {} as Record<'facilityA' | 'facilityB' | 'clinicA' | 'clinicB', string>
  group.setup(async () => {
    const tag = randomUUID().slice(0, 6)
    const admin = await seedActor([{ subject: 'all', action: 'manage' }], {
      fullName: 'مدير الهيكل',
    })
    const units = new OrgUnitsAdmin(knex(), adula().registry)
    const add = (name: string, parentId: number, type: string) =>
      units.create(admin.user.id, { parentId, name, type }).then((created) => created.id)
    const region = await add(`منطقة النقل ${tag}`, admin.orgUnitId, 'region')
    names.facilityA = `منشأة أ ${tag}`
    names.facilityB = `منشأة ب ${tag}`
    names.clinicA = `عيادة أ ${tag}`
    names.clinicB = `عيادة ب ${tag}`
    const facilityA = await add(names.facilityA, region, 'facility')
    const facilityB = await add(names.facilityB, region, 'facility')
    await add(names.clinicA, facilityA, 'clinic')
    await add(names.clinicB, facilityB, 'clinic')
    // The mover moves units in the region and is a member of facility A only.
    mover = await seedActor([{ subject: 'core.org_units', action: 'move' }], {
      fullName: 'منسق النقل',
      orgUnitId: facilityA,
    })
    await knex()('user_roles').where('role_id', mover.roleId).update({ org_unit_id: region })
  })

  test('a unit from outside the scope is not offered a target inside it', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(mover.user)
    const page = await visit('/admin/org-units')
    const options = async (unit: string) => {
      await page.getByRole('combobox', { name: `نقل ${unit} إلى` }).click()
      const list = await page.getByRole('option').allInnerTexts()
      await page.keyboard.press('Escape')
      return list.map((text) => text.trim().replace(/^(· )+/, ''))
    }
    // Clinic B lies outside the mover's scope: facility A is not offered, facility B is.
    const outside = await options(names.clinicB)
    assert.notInclude(outside, names.facilityA)
    assert.include(outside, names.facilityB)
    // Clinic A lies inside it: moving it out to facility B narrows the scope and is offered.
    const inside = await options(names.clinicA)
    assert.include(inside, names.facilityB)
  })
})
