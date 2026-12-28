import { test } from '@japa/runner'
import { join } from 'node:path'
import db from '@adonisjs/lucid/services/db'
import type { Page } from 'playwright'
import { screenshotDir, seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/**
 * #149 on the roles screen: a supplier evaluation takes its unit from its supplier, so a role
 * that may create or edit evaluations without «عرض» on الموردون has its saves refused. The role
 * page names the child and the parent, the warning appears after the save that opens the gap,
 * and it goes once the parent is granted. The save message itself stays a plain success.
 */
test.group('Roles screen scope-parent warnings (#149)', (group) => {
  let admin: UiActor
  const knex = () => db.connection().getWriteClient()
  const roles: number[] = []
  const entry = 'يستطيع الدور إنشاء «تقييمات الموردين» أو تعديلها، لكن ليس له «عرض» على «الموردون».'

  /** The single warning entry's text, with the JSX line breaks collapsed. */
  async function warningEntry(page: Page) {
    const text = await page.locator('[data-role-scope-warning]').innerText()
    return text.replace(/\s+/g, ' ').trim()
  }

  async function seedRole(rules: { subject: string; action: string }[]) {
    const [role] = await knex()('roles')
      .insert({ name: `role-scope-${Date.now()}-${roles.length}` })
      .returning('id')
    const id = Number(role.id ?? role)
    roles.push(id)
    if (rules.length)
      await knex()('role_rules').insert(rules.map((rule) => ({ role_id: id, ...rule })))
    return id
  }
  const theme = (value: 'light' | 'dark') => ({
    key: 'preference.shell.theme',
    scope: 'user',
    scope_id: String(admin.user.id),
    value: JSON.stringify(value),
  })

  group.setup(async () => {
    admin = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'مدير الأدوار' })
    return async () => {
      await knex()('settings')
        .where({ key: 'preference.shell.theme', scope: 'user', scope_id: String(admin.user.id) })
        .delete()
      await knex()('role_rules').whereIn('role_id', roles).delete()
      await knex()('roles').whereIn('id', roles).delete()
    }
  })

  test('the role page flags the role, names الموردون and clears once view is granted', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const roleId = await seedRole(
      ['view', 'create', 'update', 'delete'].map((action) => ({
        subject: 'supplier_evaluations',
        action,
      }))
    )
    await browserContext.loginAs(admin.user)
    const shots = await screenshotDir()
    for (const mode of ['light', 'dark'] as const) {
      await knex()('settings').insert(theme(mode)).onConflict(['key', 'scope', 'scope_id']).merge()
      const page = await visit(`/admin/roles/${roleId}`)
      assert.equal(
        await page.evaluate<boolean>('document.documentElement.classList.contains("dark")'),
        mode === 'dark'
      )
      const alert = page.locator('[data-role-scope-warnings]')
      await alert.getByText('صلاحيات الدور غير مكتملة', { exact: true }).waitFor()
      await page.assertElementsCount('[data-role-scope-warning]', 1)
      assert.equal(await warningEntry(page), entry)
      await alert.screenshot({ path: join(shots, `role-scope-warning-${mode}.png`) })
    }

    const page = await visit(`/admin/roles/${roleId}`)
    await page.locator('[data-role-scope-warnings]').waitFor()
    await page.getByRole('button', { name: 'سماح: الموردون / عرض', exact: true }).click()
    await page.getByRole('button', { name: 'تأكيد التغيير', exact: true }).click()
    await page.locator('button[aria-label="سماح: الموردون / عرض"][aria-pressed="true"]').waitFor()
    await page.locator('[data-role-scope-warnings]').waitFor({ state: 'detached' })
    assert.exists(
      await knex()('role_rules')
        .where({ role_id: roleId, subject: 'suppliers', action: 'view', inverted: false })
        .first()
    )
    // Opening the page again shows no warning either.
    const reopened = await visit(`/admin/roles/${roleId}`)
    await reopened.getByRole('heading', { name: 'مصفوفة الصلاحيات', exact: true }).waitFor()
    await reopened.assertElementsCount('[data-role-scope-warnings]', 0)
  })

  test('saving or removing a rule that leaves a gap shows the warning on the page', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const roleId = await seedRole([])
    await browserContext.loginAs(admin.user)
    const page = await visit(`/admin/roles/${roleId}`)
    await page.getByRole('heading', { name: 'مصفوفة الصلاحيات', exact: true }).waitFor()
    await page.assertElementsCount('[data-role-scope-warnings]', 0)

    // Granting create on the child alone opens the gap.
    await page.getByRole('button', { name: 'سماح: تقييمات الموردين / إنشاء', exact: true }).click()
    await page.getByRole('button', { name: 'تأكيد التغيير', exact: true }).click()
    await page.getByText('تم حفظ القاعدة', { exact: true }).first().waitFor()
    await page.locator('[data-role-scope-warnings]').waitFor()
    await page.assertElementsCount('[data-role-scope-warning]', 1)
    assert.equal(await warningEntry(page), entry)

    // Granting view on the parent closes it: a plain save message, no warning.
    await page.getByRole('button', { name: 'سماح: الموردون / عرض', exact: true }).click()
    await page.getByRole('button', { name: 'تأكيد التغيير', exact: true }).click()
    await page.locator('[data-role-scope-warnings]').waitFor({ state: 'detached' })
    await page.getByText('تم حفظ القاعدة', { exact: true }).first().waitFor()

    // Removing that view rule reopens it.
    await page.getByRole('button', { name: 'سماح: الموردون / عرض', exact: true }).click()
    await page.getByRole('button', { name: 'تأكيد حذف الصلاحية', exact: true }).click()
    await page.getByText('تم حذف القاعدة', { exact: true }).first().waitFor()
    await page.locator('[data-role-scope-warnings]').waitFor()
    assert.equal(await warningEntry(page), entry)
    assert.notExists(
      await knex()('role_rules')
        .where({ role_id: roleId, subject: 'suppliers', action: 'view', inverted: false })
        .first()
    )
  })

  test('saving a rule from its dialog that leaves a gap shows the warning naming الموردون', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const roleId = await seedRole([{ subject: 'supplier_evaluations', action: 'update' }])
    await browserContext.loginAs(admin.user)
    const page = await visit(`/admin/roles/${roleId}`)
    await page
      .getByRole('button', { name: 'تحرير قاعدة تقييمات الموردين / تعديل', exact: true })
      .click()
    await page.getByRole('checkbox', { name: 'ملاحظات', exact: true }).click()
    await page.getByRole('button', { name: 'حفظ القاعدة', exact: true }).click()
    await page.getByRole('button', { name: 'تأكيد التغيير', exact: true }).click()
    await page.getByText('تم حفظ القاعدة', { exact: true }).first().waitFor()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    const stored = await knex()('role_rules')
      .where({ role_id: roleId, subject: 'supplier_evaluations', action: 'update' })
      .first()
    assert.deepEqual(stored.fields, ['notes'])
    await page.locator('[data-role-scope-warnings]').waitFor()
    await page.assertElementsCount('[data-role-scope-warning]', 1)
    assert.equal(await warningEntry(page), entry)
  })

  test('an inert share rule on a resource without saved views still renders', async ({
    browserContext,
    visit,
    assert,
  }) => {
    // Migration 062 copies share rules where update exists, including resources without
    // savedViews, where setRule itself would refuse them.
    const roleId = await seedRole([
      { subject: 'supplier_evaluations', action: 'update' },
      { subject: 'supplier_evaluations', action: 'share' },
      { subject: 'suppliers', action: 'view' },
    ])
    await browserContext.loginAs(admin.user)
    const problems: string[] = []
    const page = await visit(`/admin/roles/${roleId}`)
    page.on('pageerror', (error) => problems.push(error.message))
    await page.reload()
    const row = page
      .getByRole('row')
      .filter({ hasText: 'تقييمات الموردين' })
      .filter({ hasText: 'مشاركة العروض' })
    await row.waitFor()
    await row.getByRole('button', { name: 'تحرير', exact: false }).click()
    await page.getByText('قاعدة المشاركة تشمل الكيان كله، ولا تقبل شروطًا أو حقولًا.').waitFor()
    await page.keyboard.press('Escape')
    await page.assertElementsCount('[data-role-scope-warnings]', 0)
    assert.deepEqual(problems, [])
  })
})
