import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { BaseModel } from '@adonisjs/lucid/orm'
import { createResourceTable, defineResource, type Module, type RecordData } from 'adula'
import { adula } from '#services/adula'
import { modules, registry } from '#start/modules'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

const knex = () => db.connection().getWriteClient()

// A voucher whose cancellation must say why (#135).
const vouchers = defineResource({
  name: 'ui_vouchers',
  label: { ar: 'السندات', en: 'Vouchers' },
  model: BaseModel,
  scoped: true,
  submittable: true,
  fields: {
    title: { type: 'string', required: true, label: { ar: 'البيان', en: 'Title' } },
    cancelReason: { type: 'text', label: { ar: 'سبب الإلغاء', en: 'Cancel reason' } },
  },
  list: ['title'],
  form: ['title'],
  show: ['title', 'cancelReason'],
  actions: ['view', 'create', 'update', 'submit', 'cancel'],
  cancel: { requireReason: true, reasonField: 'cancelReason' },
  validator: { validate: async (data: unknown) => data as RecordData },
})

test.group('Cancel reason in the record page', (group) => {
  let clerk: UiActor
  let id: number
  group.setup(async () => {
    clerk = await seedActor([{ subject: 'ui_vouchers', action: 'manage' }], { level: 0 })
    await knex().raw('DROP TABLE IF EXISTS ui_vouchers CASCADE')
    await createResourceTable(knex(), vouchers)
    const module: Module = {
      name: 'ui_cancel_reason',
      label: { ar: 'سبب الإلغاء', en: 'Cancel reason' },
      dependsOn: [],
      resources: [vouchers],
    }
    registry.register([...modules, module])
    const actor = await adula().actors.load(clerk.user.id)
    const saved = await adula().resources.save('ui_vouchers', actor, {
      title: 'سند صرف',
      orgUnitId: clerk.orgUnitId,
    })
    id = Number(saved.id)
    await adula().resources.transition('ui_vouchers', id, actor, 'submit', saved.version)
    return async () => {
      registry.register(modules)
      await knex().raw('DROP TABLE IF EXISTS ui_vouchers CASCADE')
    }
  })

  test('a required reason is asked for at its field, stored and shown in the activity log', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(clerk.user)
    const page = await visit(`/resources/ui_vouchers/${id}`)
    await page.getByRole('button', { name: 'إلغاء الاعتماد', exact: true }).click()
    let dialog = page.getByRole('dialog', { name: 'إلغاء الاعتماد' })
    const reason = dialog.getByLabel('سبب الإلغاء', { exact: true })
    await reason.waitFor()
    assert.equal(await reason.getAttribute('aria-required'), 'true')

    // A typed reason is not dropped without asking.
    await reason.fill('مسودة')
    await dialog.getByRole('button', { name: 'تراجع', exact: true }).click()
    const ask = page.getByRole('dialog', { name: 'إغلاق النموذج؟' })
    await ask.waitFor()
    await ask.getByRole('button', { name: 'متابعة التحرير', exact: true }).click()
    assert.equal(await reason.inputValue(), 'مسودة')

    // An empty reason is refused under its box, and nothing changes.
    await reason.fill('')
    await dialog.getByRole('button', { name: 'تأكيد', exact: true }).click()
    await dialog.getByText('هذا الحقل مطلوب', { exact: true }).waitFor()
    assert.equal(await reason.getAttribute('aria-invalid'), 'true')
    const describedBy = await reason.getAttribute('aria-describedby')
    assert.exists(describedBy)
    assert.equal(await page.locator(`[id="${describedBy}"]`).textContent(), 'هذا الحقل مطلوب')
    const pending = await knex()('ui_vouchers').where('id', id).first()
    assert.equal(pending.doc_status, 1)

    await reason.fill('خطأ في المبلغ')
    await dialog.getByRole('button', { name: 'تأكيد', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    const stored = await knex()('ui_vouchers').where('id', id).first()
    assert.equal(stored.doc_status, 2)
    assert.equal(stored.cancel_reason, 'خطأ في المبلغ')

    // The activity log shows why the document was cancelled.
    const activity = page.getByRole('region', { name: 'سجل النشاط' })
    await activity.getByText('السبب: خطأ في المبلغ', { exact: true }).waitFor()
    dialog = page.getByRole('dialog', { name: 'إلغاء الاعتماد' })
    assert.equal(await dialog.count(), 0)
  })
})
