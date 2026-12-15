import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

const knex = () => db.connection().getWriteClient()

/**
 * The person page (ADR 058 §7): the job profile is a tab, created and edited in a dialog,
 * and the person stays fixed once the profile exists.
 */
test.group('Person profiles on the person page', (group) => {
  let admin: UiActor
  let personId: number
  const name = `ممرضة المتصفح ${randomUUID().slice(0, 6)}`
  group.setup(async () => {
    admin = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'مدير الأشخاص' })
    const [person] = await knex()('users')
      .insert({
        full_name: name,
        sign_in_enabled: false,
        created_at: new Date(),
        updated_at: new Date(),
      })
      .returning('id')
    personId = person.id
    await knex()('user_org_units').insert({ user_id: personId, org_unit_id: admin.orgUnitId })
  })

  test('a job profile is created and edited in a dialog on the person page', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin.user)
    const page = await visit(`/admin/users/${personId}`)
    await page.getByRole('tab', { name: 'الملف الوظيفي', exact: true }).waitFor()
    await page.getByText('لم يُنشأ ملف لهذا الشخص بعد.').waitFor()
    await page.getByRole('button', { name: 'إنشاء الملف', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    // The form starts on this person.
    await dialog.getByRole('combobox', { name: 'الشخص' }).getByText(name).waitFor()
    await dialog.getByLabel('المسمى الوظيفي').fill('ممرضة أولى')
    await dialog.getByLabel('رقم الترخيص').fill('LIC-77')
    await dialog.getByRole('button', { name: 'حفظ السجل', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    await page.getByText('ممرضة أولى', { exact: true }).waitFor()
    const row = await knex()('staff_profiles').where('person', personId).first()
    assert.equal(row.license_no, 'LIC-77')
    // Editing keeps the person: the field is shown but cannot change.
    await page.getByRole('button', { name: 'تعديل', exact: true }).click()
    const edit = page.getByRole('dialog')
    await edit.waitFor()
    assert.isTrue(await edit.getByRole('combobox', { name: 'الشخص' }).isDisabled())
  })
})
