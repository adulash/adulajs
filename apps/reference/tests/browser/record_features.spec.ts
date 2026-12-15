import { test } from '@japa/runner'
import { join } from 'node:path'
import db from '@adonisjs/lucid/services/db'
import { seedModules } from 'adula'
import { adula } from '#services/adula'
import { registry } from '#start/modules'
import { screenshotDir, seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/**
 * Record features (ADR 063): a leave request offers comments, change history, activity,
 * saved views and export. Its dialog shows those and nothing else (no follow, tags,
 * assignments or print), and its list has no import. A supplier, which declares no
 * features, keeps them all. Light and dark, desktop and phone.
 */
test.group('Record features in the interface (ADR 063)', (group) => {
  let manager: UiActor
  let leaveId: number
  let supplierId: number

  group.setup(async () => {
    manager = await seedActor(
      [
        { subject: 'leave_requests', action: 'manage' },
        { subject: 'suppliers', action: 'manage' },
      ],
      { fullName: 'مدير الإجازات' }
    )
    await seedModules(db.connection().getWriteClient(), registry, manager.user.id)
    const leave = await adula().resources.systemSave(
      'leave_requests',
      {
        employee: manager.user.id,
        startDate: '2026-12-20',
        endDate: '2026-12-22',
        reason: 'إجازة سنوية',
        status: 'pending',
        orgUnitId: manager.orgUnitId,
      },
      undefined,
      { actorId: manager.user.id }
    )
    leaveId = Number(leave.id)
    const supplier = await adula().resources.systemSave(
      'suppliers',
      {
        code: 'SUP-0630',
        name: `مورد المزايا ${manager.user.id}`,
        commercialRegister: '1010630630',
        orgUnitId: manager.orgUnitId,
      },
      undefined,
      { actorId: manager.user.id }
    )
    supplierId = Number(supplier.id)
  })

  group.teardown(async () => {
    await db.from('leave_requests').where('id', leaveId).delete()
    await db.from('suppliers').where('id', supplierId).delete()
    await db
      .from('settings')
      .where({ key: 'preference.shell.theme', scope: 'user', scope_id: String(manager.user.id) })
      .delete()
  })

  const theme = (mode: 'light' | 'dark') =>
    db
      .table('settings')
      .insert({
        key: 'preference.shell.theme',
        scope: 'user',
        scope_id: String(manager.user.id),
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
      test(`a leave request shows only its features (${mode}, ${size.name})`, async ({
        browserContext,
        visit,
        assert,
      }) => {
        await theme(mode)
        await browserContext.loginAs(manager.user)
        const page = await visit(`/resources/leave_requests/${leaveId}`)
        await page.setViewportSize({ width: size.width, height: size.height })
        const dialog = page.getByRole('dialog')
        const panel = dialog.getByRole('region', { name: 'التعاون حول السجل' })
        await panel.getByRole('tab', { name: /التعليقات/ }).waitFor()
        await page.assertVisible(panel.getByRole('tab', { name: /سجل التغييرات/ }))
        await page.assertVisible(dialog.getByRole('region', { name: 'سجل النشاط' }))
        for (const hidden of [
          dialog.getByRole('button', { name: 'متابعة السجل' }),
          dialog.getByRole('button', { name: 'تعديل الوسوم' }),
          dialog.getByText('بلا وسوم'),
          dialog.getByRole('region', { name: 'المهام المسندة' }),
          dialog.getByRole('button', { name: 'طباعة' }),
        ])
          assert.equal(await hidden.count(), 0)
        assert.isAtMost(
          await page.evaluate<number>('document.documentElement.scrollWidth'),
          size.width + 1
        )
        await page.screenshot({
          path: join(await screenshotDir(), `record-features-${size.name}-${mode}.png`),
        })
      })

  test('the leave list has no import, and a supplier keeps every feature', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await theme('light')
    await browserContext.loginAs(manager.user)
    const leaves = await visit('/resources/leave_requests')
    await leaves.getByRole('link', { name: /إضافة/ }).first().waitFor()
    assert.equal(await leaves.getByRole('button', { name: 'استيراد من ملف' }).count(), 0)

    const suppliers = await visit(`/resources/suppliers/${supplierId}`)
    const dialog = suppliers.getByRole('dialog')
    await dialog.getByRole('button', { name: 'متابعة السجل' }).waitFor()
    await suppliers.assertVisible(dialog.getByRole('region', { name: 'المهام المسندة' }))
    await suppliers.assertVisible(dialog.getByRole('button', { name: 'طباعة' }))
    await suppliers.goto('/resources/suppliers')
    await suppliers.assertVisible(suppliers.getByRole('button', { name: 'استيراد من ملف' }))
  })
})
