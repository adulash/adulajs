import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import db from '@adonisjs/lucid/services/db'
import { createResourceTable, defineResource } from 'adula'
import type { Module, RecordData } from 'adula'
import { modules, registry } from '#start/modules'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/**
 * A registration number stored as an integer declares `display: 'plain'` and reads as
 * written; an ordinary integer keeps its digit grouping (#112).
 */
const registrations = defineResource({
  name: 'ui_registrations',
  label: { ar: 'قيود الواجهة', en: 'UI registrations' },
  recordLabel: { ar: 'قيد', en: 'Registration' },
  model: BaseModel,
  scoped: true,
  fields: {
    title: { type: 'string', required: true, label: { ar: 'الاسم', en: 'Name' } },
    registration: {
      type: 'integer',
      display: 'plain',
      filterable: true,
      label: { ar: 'رقم القيد', en: 'Registration number' },
    },
    beds: { type: 'integer', filterable: true, label: { ar: 'عدد الأسرّة', en: 'Beds' } },
  },
  list: ['title', 'registration', 'beds'],
  form: ['title', 'registration', 'beds'],
  show: ['title', 'registration', 'beds'],
  actions: ['view', 'create', 'update', 'delete'],
  validator: { validate: async (data: unknown) => data as RecordData },
})
const registrationModule: Module = {
  name: 'ui_registrations',
  label: { ar: 'قيود الواجهة', en: 'UI registrations' },
  dependsOn: [],
  resources: [registrations],
}

test.group('Integer display (#112)', (group) => {
  let admin: UiActor
  let id: number
  group.setup(async () => {
    admin = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'مدير القيود' })
    const knex = db.connection().getWriteClient()
    await knex.raw('DROP TABLE IF EXISTS ui_registrations CASCADE')
    await createResourceTable(knex, registrations)
    registry.register([...modules, registrationModule])
    const [row] = await knex('ui_registrations')
      .insert({
        title: 'مستشفى القيد',
        registration: 12345,
        beds: 12345,
        org_unit_id: admin.orgUnitId,
        created_by: admin.user.id,
        updated_by: admin.user.id,
      })
      .returning('id')
    id = Number(row.id)
    return async () => {
      registry.register(modules)
      await knex.raw('DROP TABLE IF EXISTS ui_registrations CASCADE')
      await knex('activities').where('resource', 'ui_registrations').del()
    }
  })

  test('the list, the record details and the filter chip show a plain integer ungrouped', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin.user)
    const page = await visit('/resources/ui_registrations')
    const row = page.locator('tbody tr[aria-rowindex]').first()
    await row.getByText('مستشفى القيد', { exact: true }).waitFor()
    // R1: the registration number reads 12345; R2: beds keeps today's grouping.
    const numbers = await row.locator('td bdi[dir="ltr"]').allInnerTexts()
    assert.deepEqual(numbers, ['12345', '12,345'])

    const panel = page.locator('[data-slot="popover-content"]')
    await page.getByRole('button', { name: 'تصفية رقم القيد', exact: true }).click()
    await panel.waitFor()
    await panel.getByLabel('من', { exact: true }).fill('12345')
    await panel.getByRole('button', { name: 'تطبيق', exact: true }).click()
    await panel.waitFor({ state: 'hidden' })
    await page.waitForURL(/filters%5Bregistration%5D%5Bgte%5D=12345/)
    const chips = page.getByRole('list', { name: 'التصفية المطبقة' })
    await page.assertVisible(chips.getByText('من 12345', { exact: true }))
    await page.assertElementsCount('tbody tr[aria-rowindex]', 1)

    await page.goto(`/resources/ui_registrations/${id}`)
    const value = (label: string) =>
      page.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]')
    await value('رقم القيد').getByText('12345', { exact: true }).waitFor()
    const registration = await value('رقم القيد').innerText()
    const beds = await value('عدد الأسرّة').innerText()
    assert.equal(registration.trim(), '12345')
    assert.equal(beds.trim(), '12,345')
  })
})
