import { test } from '@japa/runner'
import mail from '@adonisjs/mail/services/main'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import env from '#start/env'
import { UserInvitations } from 'adula'
import UserInvitationNotification from '#mails/user_invitation_notification'
import app from '@adonisjs/core/services/app'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { screenshotDir } from '#tests/helpers/ui_fixtures'

/** The browser global read inside page.evaluate (the test project has no DOM types). */
type Styled = { getComputedStyle: (element: unknown) => { listStyleType: string } }
type Shaped = {
  getComputedStyle: (element: unknown) => { borderTopLeftRadius: string; whiteSpace: string }
}
type Measured = {
  getBoundingClientRect: () => { height: number; left: number; right: number }
  firstElementChild: { scrollWidth: number; clientWidth: number } | null
}

test.group('Administration screens in the browser', (group) => {
  let admin: User
  let member: User
  let roleId: number
  let rootId: number
  let rootPath: string
  let movingId: number
  let targetId: number
  const unique = randomUUID().replaceAll('-', '').slice(0, 10)
  const knex = () => db.connection().getWriteClient()
  const moving = `وحدة النقل ${unique}`

  group.setup(async () => {
    admin = await User.create({
      fullName: 'مدير المتصفح',
      email: `browser-admin-${unique}@example.test`,
      password: 'browser-test-only-password',
    })
    member = await User.create({
      fullName: 'عضو المتصفح',
      email: `browser-member-${unique}@example.test`,
      password: 'browser-test-only-password',
    })
    rootPath = `br${unique}`
    const [root] = await knex()('org_units')
      .insert({ name: 'جذر المتصفح', type: 'root', path: rootPath })
      .returning('id')
    rootId = root.id
    const [source] = await knex()('org_units')
      .insert({ name: moving, type: 'department', path: `${rootPath}.tmp1${unique}` })
      .returning('id')
    movingId = source.id
    await knex()('org_units')
      .where('id', movingId)
      .update({ parent_id: rootId, path: `${rootPath}.${movingId}` })
    const [target] = await knex()('org_units')
      .insert({ name: `الوجهة ${unique}`, type: 'department', path: `${rootPath}.tmp2${unique}` })
      .returning('id')
    targetId = target.id
    await knex()('org_units')
      .where('id', targetId)
      .update({ parent_id: rootId, path: `${rootPath}.${targetId}` })
    const [adminRole] = await knex()('roles')
      .insert({ name: `browser-admin-${unique}`, permission_level: 1 })
      .returning('id')
    await knex()('role_rules').insert({ role_id: adminRole.id, subject: 'all', action: 'manage' })
    await knex()('user_roles').insert({ user_id: admin.id, role_id: adminRole.id })
    await knex()('user_org_units').insert([
      { user_id: admin.id, org_unit_id: rootId },
      { user_id: member.id, org_unit_id: rootId },
    ])
    const [role] = await knex()('roles')
      .insert({ name: `browser-role-${unique}` })
      .returning('id')
    roleId = role.id
    await knex()('user_roles').insert({ user_id: member.id, role_id: roleId })
  })

  test('invitation dialog preserves duplicate errors, sends mail and fits mobile', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const { mails } = mail.fake()
    try {
      await browserContext.loginAs(admin)
      const page = await visit('/admin/users')
      // The users page offers the invitation as its primary action.
      const invite = page.locator('main').getByRole('link', { name: 'دعوة مستخدم', exact: true })
      assert.equal(await invite.getAttribute('data-variant'), 'default')
      await invite.click()
      const dialog = page.getByRole('dialog', { name: 'دعوة مستخدم' })
      await dialog.waitFor()
      // Over the users list, with an address that opens it again.
      await page.waitForURL('**/admin/users?invite=1')
      // The dialog hides the page from assistive technology, so the list is found by its markup.
      assert.isTrue(await page.locator('main table').first().isVisible())
      assert.include(await page.locator('main h1').first().innerText(), 'الأشخاص')
      // The long dialog pattern: fixed header and footer around a scrolling body.
      assert.equal(await dialog.getAttribute('data-long-dialog'), '')
      assert.equal(await dialog.locator('[data-slot="long-dialog-footer"]').count(), 1)
      // Unchanged, «إلغاء» closes at once and the address returns to the list.
      await dialog.getByRole('button', { name: 'إلغاء', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await page.getByRole('dialog', { name: 'إغلاق النموذج؟' }).count(), 0)
      await page.waitForURL('**/admin/users')
      // The direct address opens the same dialog over the list.
      await page.goto(page.url().replace(/\/admin\/users.*$/, '/users/invite'))
      await page.waitForURL('**/admin/users?invite=1')
      await dialog.waitFor()
      await dialog.getByLabel('الاسم الكامل').fill('مستخدم الدعوة')
      await dialog.getByLabel('البريد الإلكتروني').fill(member.email)
      await dialog.getByRole('button', { name: 'إرسال الدعوة', exact: true }).click()
      await dialog.getByText('يوجد حساب بهذا البريد بالفعل', { exact: true }).waitFor()
      assert.equal(await dialog.getByLabel('الاسم الكامل').inputValue(), 'مستخدم الدعوة')
      const address = `browser-invited-${randomUUID()}@example.test`
      await dialog.getByLabel('البريد الإلكتروني').fill(address)
      await dialog.getByRole('button', { name: 'إرسال الدعوة', exact: true }).click()
      await page.getByText('تم إرسال الدعوة بالبريد.', { exact: false }).waitFor()
      mails.assertSentCount(UserInvitationNotification, 1)
      assert.isUndefined(await knex()('users').where('email', address).first())
      await page.setViewportSize({ width: 390, height: 844 })
      await dialog.evaluate(
        async (element: { getAnimations(): { finished: Promise<unknown> }[] }) => {
          await Promise.all(element.getAnimations().map((animation) => animation.finished))
        }
      )
      await mkdir(app.makePath('../../.work/screenshots'), { recursive: true })
      await page.screenshot({
        path: app.makePath('../../.work/screenshots/invite-mobile.png'),
        fullPage: true,
      })
      const bounds = await dialog.boundingBox()
      assert.isAtLeast(bounds!.x, 12)
      assert.isAtMost(bounds!.x + bounds!.width, 378)
      await dialog.getByLabel('الاسم الكامل').fill('مسودة محفوظة')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'متابعة التحرير', exact: true }).click()
      assert.equal(await dialog.getByLabel('الاسم الكامل').inputValue(), 'مسودة محفوظة')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'إغلاق دون حفظ', exact: true }).click()
      await page.waitForURL('**/admin/users')
    } finally {
      mail.restore()
    }
  })

  test('guest accepts an invitation in a dialog and signs in with the chosen password', async ({
    visit,
    assert,
  }) => {
    let token = ''
    const address = `accepted-${randomUUID()}@example.test`
    await new UserInvitations(knex()).invite(
      admin.id,
      { email: address, fullName: 'المستخدم الجديد' },
      async (invitation) => {
        token = invitation.token
      }
    )
    const page = await visit(`/invitations/${token}`)
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('كلمة المرور', { exact: true }).fill('browser-invitation-123')
    await dialog.getByLabel('تأكيد كلمة المرور').fill('different-password')
    const rejected = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && response.url().includes('/invitations/')
    )
    await dialog.getByRole('button', { name: 'إنشاء حسابي', exact: true }).click()
    const rejection = await rejected
    assert.equal(rejection.status(), 302)
    try {
      await dialog.getByRole('alert').first().waitFor()
    } finally {
      await page.screenshot({
        path: app.makePath('../../.work/screenshots/invitation-validation.png'),
        fullPage: true,
      })
    }
    await dialog.getByLabel('تأكيد كلمة المرور').fill('browser-invitation-123')
    await dialog.getByRole('button', { name: 'إنشاء حسابي', exact: true }).click()
    await page.waitForURL('**/login')
    const authenticated = await User.verifyCredentials(address, 'browser-invitation-123')
    assert.equal(authenticated.fullName, 'المستخدم الجديد')
    const again = await visit(`/invitations/${token}`)
    await again.getByRole('alert').getByText('الدعوة غير صالحة', { exact: false }).waitFor()
    await again.goto('/login')
    await again.getByLabel('البريد الإلكتروني', { exact: true }).fill(address)
    await again.getByLabel('كلمة المرور', { exact: true }).fill('browser-invitation-123')
    await again.getByRole('button', { name: 'دخول', exact: true }).click()
    await again.waitForURL((url) => url.pathname === '/')
  })

  test('initial setup asks for mail receipt and persists the negative response', async ({
    browserContext,
    visit,
    assert,
  }) => {
    mail.fake()
    try {
      await browserContext.loginAs(admin)
      const page = await visit('/admin/setup')
      await page.getByRole('heading', { name: 'الإعداد الأولي', exact: true }).waitFor()
      await page.getByRole('button', { name: 'إرسال بريد تجريبي', exact: true }).click()
      await page
        .getByRole('dialog')
        .getByRole('heading', { name: 'هل وصل البريد التجريبي؟' })
        .waitFor()
      assert.include(await page.getByRole('dialog').innerText(), admin.email)
      await page.getByRole('button', { name: 'لم تصل الرسالة', exact: true }).click()
      await page.getByRole('status').filter({ hasText: 'أفاد المدير بعدم وصول الرسالة' }).waitFor()
      await page.reload()
      await page.getByRole('status').filter({ hasText: 'أفاد المدير بعدم وصول الرسالة' }).waitFor()
      assert.equal(await page.getByRole('dialog').count(), 0)
    } finally {
      mail.restore()
    }
  })

  test('setup identity review uses a dialog and requires explicit approval', async ({
    browserContext,
    visit,
  }) => {
    await browserContext.loginAs(admin)
    const page = await visit('/admin/setup')
    await page.getByRole('button', { name: 'مراجعة الهوية', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'أعتمد الهوية الحالية' }).click()
    await page.getByText('اعتمد المدير الهوية الحالية', { exact: true }).waitFor()
    await page.reload()
    await page.getByText('اعتمد المدير الهوية الحالية', { exact: true }).waitFor()
  })

  test('storage setup guide lists ordered steps and copies its environment lines', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin)
    const page = await visit('/admin/setup')
    await page.evaluate(() => {
      const copied: string[] = []
      ;(globalThis as unknown as { copied: string[] }).copied = copied
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => void copied.push(text) },
      })
    })
    await page.getByRole('button', { name: 'إعداد التخزين', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('heading', { name: 'إعداد الملفات' }).waitFor()
    const steps = dialog.getByTestId('setup-guide-steps').locator(':scope > li')
    assert.equal(await steps.count(), 4)
    // Steps are numbered ١. ٢. ٣. like the page's section titles, still as an ordered list.
    for (let index = 0; index < 4; index++)
      assert.equal(
        await steps
          .nth(index)
          .evaluate(
            (item) => (globalThis as unknown as Styled).getComputedStyle(item).listStyleType
          ),
        'arabic-indic'
      )
    assert.include(await steps.nth(0).innerText(), 'أضف المتغيرات التالية')
    assert.include(await steps.nth(2).innerText(), 'فحص التخزين')
    assert.include(await steps.nth(3).innerText(), 'node ace adula:storage:migrate local s3')
    // The same copy pattern as the mail setup: environment lines in one block, copied at once;
    // the optional endpoint is commented out so an empty value never fails validation.
    const lines = [
      'DRIVE_DISK=s3',
      'AWS_ACCESS_KEY_ID=',
      'AWS_SECRET_ACCESS_KEY=',
      'AWS_REGION=',
      'S3_BUCKET=',
      '# AWS_ENDPOINT=',
    ].join('\n')
    assert.equal(await steps.nth(0).getByTestId('setup-guide-env-lines').innerText(), lines)
    const variables = steps.nth(0).getByRole('list', { name: 'المتغيرات' }).getByRole('listitem')
    assert.equal(await variables.count(), 6)
    assert.include(await variables.last().innerText(), 'AWS_ENDPOINT')
    assert.include(await variables.last().innerText(), 'اختياري')
    await steps.nth(0).getByRole('button', { name: 'نسخ الأسطر', exact: true }).click()
    await steps.nth(0).getByRole('button', { name: 'تم النسخ', exact: true }).waitFor()
    await dialog
      .getByRole('button', { name: 'نسخ node ace adula:storage:migrate local s3', exact: true })
      .click()
    assert.deepEqual(
      await page.evaluate(() => (globalThis as unknown as { copied: string[] }).copied),
      [lines, 'node ace adula:storage:migrate local s3']
    )
    assert.include(await dialog.getByRole('alert').innerText(), 'لا ينقل الملفات القائمة')
  })

  test('mail settings are saved from the dialog, and the password is write-only', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const secret = `smtp-browser-${randomUUID()}`
    const allowPrivate = {
      raw: process.env.WEBHOOKS_ALLOW_PRIVATE,
      value: env.get('WEBHOOKS_ALLOW_PRIVATE'),
    }
    // The form saves a loopback relay, which only the explicit opt-in allows.
    env.set('WEBHOOKS_ALLOW_PRIVATE', true)
    try {
      await browserContext.loginAs(admin)
      const page = await visit('/admin/settings/mail')
      // A tab of the horizontal «الإعدادات» row (owner decision 22), selected on its own address.
      const tab = page.getByRole('tab', { name: 'البريد' })
      assert.equal(await tab.getAttribute('aria-selected'), 'true')
      assert.include(await page.locator('main').innerText(), 'لا إعداد محفوظ بعد')
      await page.evaluate(() => {
        const copied: string[] = []
        ;(globalThis as unknown as { copied: string[] }).copied = copied
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: async (text: string) => void copied.push(text) },
        })
      })
      await page.getByRole('button', { name: 'إعداد البريد', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'إعداد البريد' })
      await dialog.waitFor()
      const field = (name: string) => dialog.getByLabel(name, { exact: true })
      assert.equal(await field('خادم SMTP').inputValue(), 'smtp.gmail.com')
      assert.equal(await field('المنفذ').inputValue(), '465')

      // A provider fills the server, port, security and fixed username.
      await dialog.getByRole('combobox', { name: 'مزود البريد' }).click()
      await page.getByRole('option', { name: 'SendGrid', exact: true }).click()
      await page.getByRole('listbox').waitFor({ state: 'detached' })
      assert.equal(await field('خادم SMTP').inputValue(), 'smtp.sendgrid.net')
      assert.equal(await field('المنفذ').inputValue(), '587')
      assert.equal(await field('اسم المستخدم').inputValue(), 'apikey')
      assert.include(
        await dialog.getByRole('combobox', { name: 'نوع الأمان' }).innerText(),
        'STARTTLS'
      )
      assert.include(await dialog.innerText(), 'مفتاح API من SendGrid')
      // The environment lines stay available as the alternative.
      const lines = await dialog.getByTestId('mail-env-lines').innerText()
      assert.include(lines, 'SMTP_HOST=smtp.sendgrid.net')
      assert.match(lines, /^SMTP_PASSWORD=$/m)
      await dialog.getByRole('button', { name: 'نسخ الأسطر', exact: true }).click()
      const copied = await page.evaluate(
        () => (globalThis as unknown as { copied: string[] }).copied
      )
      assert.deepEqual(copied, [lines.trim()])

      await field('خادم SMTP').fill('127.0.0.1')
      await field('المنفذ').fill('2525')
      await field('كلمة المرور').fill(secret)
      await field('اسم المرسل').fill('نظام الاختبار')
      await field('عنوان المرسل').fill('no-reply@example.test')
      await dialog.getByRole('button', { name: 'حفظ', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      await page.getByText('تم حفظ إعداد البريد').waitFor()
      const stored = await knex()('settings').where('key', 'mail.smtp').first()
      assert.equal(stored.value.host, '127.0.0.1')
      assert.equal(stored.value.port, 2525)
      assert.equal(stored.value.preset, 'sendgrid')
      assert.isString(stored.value.secret)
      assert.notInclude(JSON.stringify(stored.value), secret)
      // The tab now shows the saved settings in force, the password only as a state. The page
      // reloads its props after the success message, so wait for the new summary first.
      await page
        .locator('main')
        .getByText('يرسل النظام بالإعداد المحفوظ هنا.', { exact: false })
        .waitFor()
      const summary = await page.locator('main').innerText()
      assert.include(summary, 'يرسل النظام بالإعداد المحفوظ هنا.')
      assert.include(summary, '127.0.0.1:2525')
      assert.include(summary, 'محفوظة')
      assert.notInclude(await page.content(), secret)

      // Reopened, the password is a saved state with «تغيير» and «حذف», never a value.
      await page.getByRole('button', { name: 'إعداد البريد', exact: true }).click()
      await dialog.waitFor()
      const passwordGroup = dialog.getByRole('group', { name: 'كلمة المرور' })
      await passwordGroup.getByText('كلمة مرور محفوظة').waitFor()
      assert.equal(await dialog.locator('input[type="password"]').count(), 0)
      assert.notInclude(await page.content(), secret)
      await passwordGroup.getByRole('button', { name: 'تغيير', exact: true }).click()
      assert.equal(await field('كلمة المرور').inputValue(), '')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })

      await page.getByRole('button', { name: 'إعداد البريد', exact: true }).click()
      await dialog.waitFor()
      await passwordGroup.getByRole('button', { name: 'حذف', exact: true }).click()
      const confirmation = page.getByRole('alertdialog', { name: 'حذف كلمة مرور البريد؟' })
      await confirmation.getByRole('button', { name: 'حذف كلمة المرور', exact: true }).click()
      await page.getByText('تم حذف كلمة مرور البريد.').waitFor()
      await field('كلمة المرور').waitFor()
      const cleared = await knex()('settings').where('key', 'mail.smtp').first()
      assert.notProperty(cleared.value, 'secret')
    } finally {
      env.set('WEBHOOKS_ALLOW_PRIVATE', allowPrivate.value as never)
      if (allowPrivate.raw === undefined) delete process.env.WEBHOOKS_ALLOW_PRIVATE
      else process.env.WEBHOOKS_ALLOW_PRIVATE = allowPrivate.raw
      await knex()('settings').where('key', 'mail.smtp').delete()
    }
  })

  test('toggling a matrix cell writes the rule and the page reflects it', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin)
    const page = await visit(`/admin/roles/${roleId}`)
    const allow = page.getByRole('button', { name: 'سماح: المهام / عرض', exact: true })
    const deny = page.getByRole('button', { name: 'منع: المهام / عرض', exact: true })
    assert.equal(await allow.getAttribute('aria-pressed'), 'false')
    await allow.click()
    await page.getByRole('button', { name: 'تراجع', exact: true }).click()
    assert.notExists(
      await knex()('role_rules')
        .where({ role_id: roleId, subject: 'tasks', action: 'view', inverted: false })
        .first()
    )
    await allow.click()
    await page.getByRole('button', { name: 'تأكيد التغيير', exact: true }).click()
    await page.locator('button[aria-label="سماح: المهام / عرض"][aria-pressed="true"]').waitFor()
    assert.exists(
      await knex()('role_rules')
        .where({ role_id: roleId, subject: 'tasks', action: 'view', inverted: false })
        .first()
    )
    await deny.click()
    await page.getByRole('button', { name: 'تأكيد التغيير', exact: true }).click()
    await page.locator('button[aria-label="منع: المهام / عرض"][aria-pressed="true"]').waitFor()
    assert.exists(
      await knex()('role_rules')
        .where({ role_id: roleId, subject: 'tasks', action: 'view', inverted: true })
        .first()
    )
    // all, core.users, core.org_units (ADR 057 §5) and core.ai (ADR 052), then one row per
    // registered resource subject; the suppliers fixture adds four (ADR 045, #115, its visits
    // #132), the order_documents fixture one (ADR 047), the organization fixture its facility
    // profile (ADR 057 §2) and the staff fixture three (ADR 062, its job profile ADR 058 §7).
    await page.assertElementsCount('tbody tr', 4 + 8 + 1 + 1 + 4 + 1 + 1 + 3)
    await allow.click()
    await page.getByRole('button', { name: 'تأكيد حذف الصلاحية', exact: true }).click()
    await page.locator('button[aria-label="سماح: المهام / عرض"][aria-pressed="false"]').waitFor()
    assert.notExists(
      await knex()('role_rules')
        .where({ role_id: roleId, subject: 'tasks', action: 'view', inverted: false })
        .first()
    )
  })

  test('a rule condition can name the current user on a user field', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await knex()('role_rules').insert({
      role_id: roleId,
      subject: 'order_inspections',
      action: 'update',
    })
    await browserContext.loginAs(admin)
    const page = await visit(`/admin/roles/${roleId}`)
    await page
      .getByRole('button', { name: 'تحرير قاعدة تفتيش الطلبات / تعديل', exact: true })
      .click()
    await page.getByRole('button', { name: 'إضافة شرط', exact: true }).click()
    // The current-user choice appears only for user fields and the creator/updater.
    await page.getByRole('combobox', { name: 'حقل الشرط 1', exact: true }).click()
    await page.getByRole('option', { name: 'الملاحظات', exact: true }).click()
    await page.assertNotExists(
      page.getByRole('button', { name: 'المستخدم الحالي للشرط 1', exact: true })
    )
    await page.getByRole('combobox', { name: 'حقل الشرط 1', exact: true }).click()
    await page.getByRole('option', { name: 'المفتش', exact: true }).click()
    const current = page.getByRole('button', { name: 'المستخدم الحالي للشرط 1', exact: true })
    await current.click()
    assert.equal(await current.getAttribute('aria-pressed'), 'true')
    await page.assertInputValue(
      page.getByRole('textbox', { name: 'قيمة الشرط 1', exact: true }),
      'المستخدم الحالي'
    )
    await page.getByRole('button', { name: 'حفظ القاعدة', exact: true }).click()
    await page.getByRole('button', { name: 'تأكيد التغيير', exact: true }).click()
    // The rules table names the placeholder instead of showing it as a literal value.
    await page.assertVisible(page.getByText('{"inspector":{"$eq":المستخدم الحالي}}'))
    const stored = await knex()('role_rules')
      .where({ role_id: roleId, subject: 'order_inspections', action: 'update' })
      .first()
    assert.deepEqual(stored.conditions, { inspector: { $eq: '$actor.id' } })
  })

  test('moving an org unit updates its path in the tree', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin)
    const page = await visit('/admin/org-units')
    const moveButton = page.getByRole('button', { name: `نقل ${moving}`, exact: true })
    // «نقل» waits until another parent is chosen.
    assert.isTrue(await moveButton.isDisabled())
    await page.getByRole('combobox', { name: `نقل ${moving} إلى`, exact: true }).click()
    await page.getByRole('option', { name: new RegExp(`الوجهة ${unique}$`) }).click()
    assert.isTrue(await moveButton.isEnabled())
    await moveButton.click()
    const path = `${rootPath}.${targetId}.${movingId}`
    await page.getByText(path, { exact: true }).waitFor()
    const row = await knex()('org_units').where('id', movingId).first()
    assert.equal(String(row.path), path)
    assert.equal(row.parent_id, targetId)
  })

  test('a unit changes type through the declared types its parent allows (ADR 057)', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const name = `قسم النوع ${unique}`
    const [unit] = await knex()('org_units')
      .insert({ name, type: 'department', parent_id: rootId, path: `${rootPath}.tmp3${unique}` })
      .returning('id')
    await knex()('org_units')
      .where('id', unit.id)
      .update({ path: `${rootPath}.${unit.id}` })
    await browserContext.loginAs(admin)
    const page = await visit('/admin/org-units')
    await page.getByRole('button', { name: `تغيير نوع ${name}`, exact: true }).click()
    await page.getByRole('dialog').waitFor()
    await page.getByRole('combobox', { name: 'النوع الجديد', exact: true }).click()
    // Under a root unit only the types it allows are offered: a clinic is not.
    await page.assertNotExists(page.getByRole('option', { name: 'عيادة', exact: true }))
    await page.getByRole('option', { name: 'منطقة', exact: true }).click()
    await page.getByRole('button', { name: 'حفظ', exact: true }).click()
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    const row = await knex()('org_units').where('id', unit.id).first()
    assert.equal(row.type, 'region')
  })

  test('a unit code is set through its dialog and shown in the tree (ADR 057 §3)', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const code = `B${unique}`
    await browserContext.loginAs(admin)
    const page = await visit('/admin/org-units')
    await page.getByRole('button', { name: `رمز ${moving}`, exact: true }).click()
    await page.getByRole('dialog').waitFor()
    await page.getByLabel('الرمز', { exact: true }).fill(code)
    await page.getByRole('button', { name: 'حفظ', exact: true }).click()
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await page.getByText(code, { exact: true }).waitFor()
    const row = await knex()('org_units').where('id', movingId).first()
    assert.equal(row.code, code)
  })

  test('a facility profile is created in a dialog on the unit page (ADR 057 §2)', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const name = `منشأة الملف ${unique}`
    const [unit] = await knex()('org_units')
      .insert({ name, type: 'facility', parent_id: rootId, path: `${rootPath}.tmp4${unique}` })
      .returning('id')
    await knex()('org_units')
      .where('id', unit.id)
      .update({ path: `${rootPath}.${unit.id}` })
    await browserContext.loginAs(admin)
    const tree = await visit('/admin/org-units')
    await tree.getByRole('link', { name, exact: true }).click()
    await tree.getByRole('tab', { name: 'ملف المنشأة', exact: true }).waitFor()
    await tree.getByText('لم يُنشأ ملف لهذه الوحدة بعد.').waitFor()
    await tree.getByRole('button', { name: 'إنشاء الملف', exact: true }).click()
    const dialog = tree.getByRole('dialog')
    await dialog.waitFor()
    await dialog.getByLabel('الاسم التجاري').fill('مستشفى المتصفح')
    await dialog.getByLabel('عدد الأسرّة').fill('12')
    await dialog.getByRole('button', { name: 'حفظ السجل', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    await tree.getByText('مستشفى المتصفح', { exact: true }).waitFor()
    const row = await knex()('facility_profiles').where('org_unit_id', unit.id).first()
    assert.equal(row.trade_name, 'مستشفى المتصفح')
    assert.equal(row.beds, 12)
  })

  test('own administrator grant requires confirmation and cannot be removed', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin)
    const assignment = await knex()('user_roles').where('user_id', admin.id).first()
    const page = await visit(`/admin/roles/${assignment.role_id}`)
    await page.getByRole('button', { name: /^تفاصيل قاعدة/ }).click()
    await page.getByRole('dialog').waitFor()
    await page.locator('[data-slot="dialog-overlay"]').click({ position: { x: 4, y: 4 } })
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: /^حذف قاعدة/ }).click()
    await page.getByRole('button', { name: 'تأكيد حذف الصلاحية', exact: true }).click()
    await page
      .getByText(/لا يمكنك إزالة صلاحية إدارة النظام من حسابك الحالي|سيزيل آخر مدير نشط للنظام/)
      .waitFor()
    assert.exists(
      await knex()('role_rules')
        .where({ role_id: assignment.role_id, subject: 'all', action: 'manage', inverted: false })
        .first()
    )
    // Back to the users through the section's tab (ADR 049).
    await page.getByRole('tab', { name: 'الأشخاص', exact: true }).click()
    await page.getByRole('heading', { name: 'الأشخاص', exact: true }).waitFor()
  })

  test('authenticated navigation preserves the workspace and honors reduced motion', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin)
    const page = await visit('/')
    await page.locator('[data-workspace-shell]').waitFor()
    await page.evaluate('window.__testShell = document.querySelector("[data-workspace-shell]")')
    // A section entry, then its page as a tab (ADR 049): the shell stays mounted throughout.
    await page
      .getByRole('navigation', { name: 'التنقل الإداري' })
      .getByRole('link', { name: 'الأشخاص والصلاحيات' })
      .click()
    await page
      .getByRole('tablist', { name: 'صفحات القسم: الأشخاص والصلاحيات' })
      .getByRole('tab', { name: 'الأدوار والصلاحيات', exact: true })
      .click()
    await page.getByRole('heading', { name: 'الأدوار والصلاحيات', exact: true }).waitFor()
    assert.isTrue(
      await page.evaluate<boolean>(
        'window.__testShell === document.querySelector("[data-workspace-shell]")'
      )
    )
    await page.emulateMedia({ reducedMotion: 'reduce' })
    assert.equal(
      await page.evaluate<string>(
        'getComputedStyle(document.querySelector(".adula-page-enter")).animationName'
      ),
      'none'
    )
  })

  test('the sidebar puts daily work first and keeps administration in one categorized entry', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const [failed] = await knex()('workflow_runs')
      .insert({
        id: randomUUID(),
        resource: 'orders',
        record_id: 1,
        definition: 'sidebar_probe',
        definition_version: 1,
        snapshot: JSON.stringify({ value: 'start' }),
        status: 'failed',
      })
      .returning('id')
    try {
      await browserContext.loginAs(admin)
      const page = await visit('/')
      const main = page.getByRole('navigation', { name: 'التنقل الرئيسي' })
      await main.getByRole('link', { name: 'نظرة عامة' }).waitFor()
      // «مهامي» moved beside the notification bell (#156).
      assert.equal(await main.getByRole('link', { name: /مهامي/ }).count(), 0)
      await page.getByTestId('my-tasks-button').waitFor()
      // Approvals merged into My tasks; the overview has no duplicate home link.
      assert.equal(await page.getByRole('link', { name: 'صندوق الموافقات' }).count(), 0)
      assert.equal(await page.getByRole('link', { name: 'الصفحة الرئيسية' }).count(), 0)
      // Administration is exactly two entries, inside and outside the admin area (owner's
      // review, ADR 049), with no sub-items; the alerts count sits on «الإعدادات».
      assert.equal(await page.getByRole('link', { name: 'الأدوار والصلاحيات' }).count(), 0)
      const areas = page.getByRole('navigation', { name: 'التنقل الإداري' })
      const titles = async () => {
        await areas.getByRole('link').first().waitFor()
        const texts = await areas.getByRole('link').allInnerTexts()
        return texts.map((text) => text.replace(/\d+/g, '').trim())
      }
      assert.deepEqual(await titles(), ['الأشخاص والصلاحيات', 'الإعدادات'])
      // The count is the entry's SidebarMenuBadge (ADR 055) and part of the link's name.
      const settings = areas.getByRole('link', { name: /^الإعدادات .*تنبيه إداري/ })
      await page.assertVisible(
        areas
          .getByRole('listitem')
          .filter({ has: page.getByRole('link', { name: /^الإعدادات .*تنبيه إداري/ }) })
          .locator('[data-sidebar=menu-badge] [data-slot=badge]')
      )
      await settings.click()
      await page.waitForURL(/\/admin\/(setup|settings)$/)
      assert.deepEqual(await titles(), ['الأشخاص والصلاحيات', 'الإعدادات'])
      // The failed workflow's count is on its own tab, which opens the failures.
      const failures = page
        .getByRole('tablist', { name: 'صفحات القسم: الإعدادات' })
        .getByRole('tab', { name: /^تدفقات فاشلة/ })
      await page.assertVisible(failures.getByLabel(/تنبيه إداري/))
      // A count badge, not a coloured frame around the tab (owner decision 22).
      assert.equal(await failures.locator('[data-slot=badge]').count(), 1)
      // At 1440 the wrapped tabs keep «تدفقات فاشلة» and its badge whole inside the window.
      await page.setViewportSize({ width: 1440, height: 900 })
      for (const part of [failures, failures.locator('[data-slot=badge]')]) {
        const box = (await part.boundingBox())!
        assert.isAtLeast(box.x, 0)
        assert.isAtMost(box.x + box.width, 1440)
        assert.isAtLeast(box.y, 0)
        assert.isAtMost(box.y + box.height, 900)
      }
      assert.notEqual(
        await failures.evaluate('(element) => getComputedStyle(element).borderTopColor'),
        await page.evaluate<string>(
          `(() => { const probe = document.createElement('span'); probe.className = 'border-destructive'; document.body.append(probe); const value = getComputedStyle(probe).borderTopColor; probe.remove(); return value })()`
        )
      )
      await failures.click()
      await page.waitForURL((url) => url.pathname === '/admin/workflows')
      assert.equal(await failures.getAttribute('aria-selected'), 'true')

      // A member without create rights sees neither imports nor administration.
      await browserContext.clearCookies()
      await browserContext.loginAs(member)
      const plain = await visit('/')
      await plain.getByRole('navigation', { name: 'التنقل الرئيسي' }).waitFor()
      assert.equal(await plain.getByRole('link', { name: 'الاستيراد' }).count(), 0)
      assert.equal(await plain.getByRole('navigation', { name: 'التنقل الإداري' }).count(), 0)
      assert.equal(await plain.getByRole('link', { name: /^الإعدادات/ }).count(), 0)
    } finally {
      await knex()('workflow_runs').where('id', failed.id).delete()
    }
  })

  test('an administrator adds an inbound webhook source and receives its secret once', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin)
    const page = await visit('/admin/webhooks')
    await page.getByRole('heading', { name: 'الروابط الواردة' }).waitFor()
    await page.getByRole('button', { name: 'إضافة مصدر وارد', exact: true }).click()
    const form = page.getByRole('dialog', { name: 'إضافة مصدر وارد' })
    await form.getByLabel('الاسم', { exact: true }).fill('مستودعات الشيفرة')
    await form.getByLabel('المفتاح في العنوان', { exact: true }).fill(`git_${unique}`)
    await form.getByRole('button', { name: 'حفظ', exact: true }).click()
    const secret = page.getByRole('dialog', { name: 'مفتاح التوقيع للمرسل' })
    await secret.waitFor()
    await secret.getByText(`/webhooks/in/git_${unique}`).waitFor()
    await secret.getByRole('button', { name: 'تم', exact: true }).click()
    await page.getByText(`POST http://`, { exact: false }).first().waitFor()
    const stored = await knex()('inbound_sources').where('key', `git_${unique}`).first()
    assert.equal(stored.name, 'مستودعات الشيفرة')
    await knex()('inbound_sources').where('id', stored.id).delete()
  })

  test('the bell shows the unread count and clears after mark-all-read', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await knex()('notifications').insert([
      { user_id: member.id, title: 'تنبيه أول', body: 'نص الإشعار' },
      { user_id: member.id, title: 'تنبيه ثانٍ', body: 'نص الإشعار' },
    ])
    await browserContext.loginAs(member)
    const page = await visit('/notifications')
    assert.equal(await page.getByTestId('unread-count').textContent(), '2')
    await page.getByRole('button', { name: 'تعيين الكل كمقروء', exact: true }).click()
    await page.getByTestId('unread-count').waitFor({ state: 'detached' })
    await page.getByText('لا إشعارات غير مقروءة', { exact: true }).waitFor()
    const unread = await knex()('notifications').where({ user_id: member.id }).whereNull('read_at')
    assert.lengthOf(unread, 0)
  })

  test('the user page starts with no role and asks a dedicated confirmation for full administration', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const [ordinary] = await knex()('roles')
      .insert({ name: `browser-ordinary-${unique}` })
      .returning('id')
    const privileged = await knex()('user_roles').where('user_id', admin.id).first()
    const [privilegedRole] = await knex()('roles').where('id', privileged.role_id).select('name')
    await browserContext.loginAs(admin)
    const page = await visit(`/admin/users/${member.id}`)
    // The shell names the signed-in administrator, not the account the page shows.
    await page
      .getByRole('button', { name: 'قائمة الحساب', exact: true })
      .getByText(admin.fullName!)
      .waitFor()
    const role = page.getByRole('combobox', { name: 'الدور', exact: true })
    assert.include(await role.textContent(), 'اختر دوراً')
    const form = page.locator('form').filter({ has: role })
    const submit = form.getByRole('button', { name: 'إسناد الدور', exact: true })
    assert.isTrue(await submit.isDisabled())

    await role.click()
    await page
      .getByRole('option', { name: `${privilegedRole.name} (إدارة كاملة)`, exact: true })
      .click()
    await submit.click()
    const grant = page.getByRole('alertdialog', { name: 'منح الإدارة الكاملة؟' })
    await grant.waitFor()
    await grant.getByRole('button', { name: 'تراجع', exact: true }).click()
    await grant.waitFor({ state: 'hidden' })
    assert.notExists(
      await knex()('user_roles').where({ user_id: member.id, role_id: privileged.role_id }).first()
    )

    await role.click()
    await page.getByRole('option', { name: `browser-ordinary-${unique}`, exact: true }).click()
    await submit.click()
    const ordinaryDialog = page.getByRole('alertdialog', { name: 'إسناد الدور؟' })
    await ordinaryDialog.getByRole('button', { name: 'إسناد الدور', exact: true }).click()
    await ordinaryDialog.waitFor({ state: 'hidden' })
    await page.getByRole('cell', { name: `browser-ordinary-${unique}`, exact: true }).waitFor()
    assert.exists(
      await knex()('user_roles').where({ user_id: member.id, role_id: ordinary.id }).first()
    )

    // Access-ending actions sit in their own section, apart from the header.
    const danger = page.locator('[data-slot="card"]').filter({ hasText: 'إجراءات حساسة' })
    for (const name of ['تعطيل الحساب', 'إنهاء الجلسات', 'إلغاء جميع الرموز', 'انتحال الحساب'])
      assert.equal(await danger.getByRole('button', { name, exact: true }).count(), 1, name)
  })

  test('the activity log filters by actor name and reads changed fields', async ({
    browserContext,
    visit,
  }) => {
    const [entry] = await knex()('activities')
      .insert({
        resource: 'customers',
        record_id: 2147483001,
        actor_id: admin.id,
        action: 'update',
        changes: JSON.stringify({ fields: ['name', 'email'] }),
      })
      .returning('id')
    await knex()('field_changes').insert({
      activity_id: entry.id,
      resource: 'customers',
      record_id: 2147483001,
      field: 'email',
      before: JSON.stringify(`old-${unique}@example.test`),
      after: JSON.stringify(`new-${unique}@example.test`),
    })
    await browserContext.loginAs(admin)
    const page = await visit('/admin/activity')
    await page.getByRole('combobox', { name: 'المنفّذ', exact: true }).click()
    await page.getByRole('option', { name: admin.fullName!, exact: true }).click()
    await page.getByRole('button', { name: 'تصفية', exact: true }).click()
    await page.waitForURL((url) => url.searchParams.get('actorId') === String(admin.id))
    const row = page.getByRole('row').filter({ hasText: `new-${unique}@example.test` })
    await row.getByText('البريد الإلكتروني:', { exact: true }).waitFor()
    await row.getByText(`old-${unique}@example.test`, { exact: true }).waitFor()
    await row.getByText('العملاء', { exact: true }).waitFor()
    await row.getByText('تعديل', { exact: true }).waitFor()
  })

  test('impersonation switches the session and can be ended', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin)
    const page = await visit(`/admin/users/${member.id}`)
    await page.getByRole('button', { name: 'انتحال الحساب', exact: true }).click()
    // Starting asks for a written reason in a dialog; nothing starts before it is given.
    const dialog = page.getByRole('dialog', { name: `انتحال حساب ${member.fullName}` })
    await dialog.waitFor()
    const start = dialog.getByRole('button', { name: 'بدء الانتحال', exact: true })
    assert.isTrue(await start.isDisabled())
    await dialog.getByLabel('سبب الانتحال', { exact: true }).fill('قصير')
    assert.isTrue(await start.isDisabled())
    assert.lengthOf(
      await knex()('activities').where({
        resource: 'core.users',
        record_id: member.id,
        action: 'impersonate',
      }),
      0
    )
    const reason = 'مراجعة مشكلة في عرض الطلبات أبلغ عنها المستخدم'
    await dialog.getByLabel('سبب الانتحال', { exact: true }).fill(reason)
    await start.click()
    await page.getByText(`أنت تتصفح باسم ${member.fullName}`).waitFor()
    assert.equal(await page.getByRole('link', { name: 'الأشخاص', exact: true }).count(), 0)
    await page.getByRole('button', { name: 'إنهاء الانتحال', exact: true }).click()
    await page.waitForURL(`**/admin/users/${member.id}`)
    await page.getByRole('heading', { name: member.fullName!, exact: true }).waitFor()
    assert.equal(await page.getByText('أنت تتصفح باسم').count(), 0)
    const log = await knex()('activities')
      .where({ resource: 'core.users', record_id: member.id })
      .whereIn('action', ['impersonate', 'stop_impersonation'])
      .orderBy('id')
    assert.deepEqual(
      log.map((row) => row.action),
      ['impersonate', 'stop_impersonation']
    )
    assert.equal(log[0].changes.reason, reason)
    assert.isNumber(log[1].changes.durationSeconds)
  })

  test('the users table keeps long values inside its frame at 1440×900 in light and dark', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const long = `${unique}-${'a'.repeat(48)}`
    const wide = await User.create({
      fullName: `مستخدم باسم طويل جدًا لاختبار التفاف الجدول ${unique}`,
      email: `very-long-address-for-the-users-table-${long}@example.test`,
      password: 'browser-test-only-password',
    })
    const [role] = await knex()('roles')
      .insert({ name: `role-with-a-very-long-name-${long}` })
      .returning('id')
    const [unit] = await knex()('org_units')
      .insert({
        name: `وحدة باسم طويل ${long}`,
        type: 'department',
        path: `${rootPath}.w${unique}`,
      })
      .returning('id')
    await knex()('user_roles').insert({ user_id: wide.id, role_id: role.id })
    await knex()('user_org_units').insert({ user_id: wide.id, org_unit_id: unit.id })
    const theme = (value: string) => ({
      key: 'preference.shell.theme',
      scope: 'user',
      scope_id: String(admin.id),
      value: JSON.stringify(value),
    })
    try {
      // The full sidebar is the default and narrows the workspace the most.
      await knex()('settings')
        .whereIn('key', ['preference.shell.sidebar', 'preference.shell.theme'])
        .where({ scope: 'user', scope_id: String(admin.id) })
        .delete()
      await browserContext.loginAs(admin)
      for (const mode of ['light', 'dark'] as const) {
        await knex()('settings')
          .insert(theme(mode))
          .onConflict(['key', 'scope', 'scope_id'])
          .merge()
        const page = await visit(`/admin/users?q=${unique}-`)
        await page.setViewportSize({ width: 1440, height: 900 })
        assert.equal(
          await page.evaluate<boolean>('document.documentElement.classList.contains("dark")'),
          mode === 'dark'
        )
        await page.locator('[data-workspace-shell][data-sidebar="expanded"]').waitFor()
        const row = page.getByRole('row').filter({ hasText: wide.email })
        await row.getByRole('link', { name: 'تفاصيل' }).waitFor()
        const sizes = await page.evaluate<{
          page: [number, number]
          table: [number, number]
          frame: [number, number]
          cells: [number, number][]
        }>(`(() => {
          const span = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.right] }
          const table = document.querySelector('main table')
          const frame = table.closest('section')
          return {
            page: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
            table: [table.parentElement.scrollWidth, table.parentElement.clientWidth],
            frame: span(frame),
            cells: [...table.querySelectorAll('th, td')].map(span),
          }
        })()`)
        assert.isAtMost(sizes.page[0], sizes.page[1], `${mode}: the page scrolls sideways`)
        assert.isAtMost(
          sizes.table[0],
          sizes.table[1],
          `${mode}: the table is wider than its frame`
        )
        for (const [left, right] of sizes.cells) {
          assert.isAtLeast(left, sizes.frame[0] - 1, `${mode}: a cell starts outside the frame`)
          assert.isAtMost(right, sizes.frame[1] + 1, `${mode}: a cell ends outside the frame`)
        }
        // A name longer than its cell keeps the standard pill Badge: one line, fully rounded,
        // cut with an ellipsis inside the frame, and shown in full in a Tooltip.
        const roleName = `role-with-a-very-long-name-${long}`
        const badge = row
          // TooltipTrigger replaces the Badge's data-slot; its variant attribute remains.
          .locator('[data-variant="secondary"]')
          .filter({ hasText: 'role-with-a-very-long-name' })
        const shape = await badge.evaluate((element) => {
          const style = (globalThis as unknown as Shaped).getComputedStyle(element)
          const box = (element as unknown as Measured).getBoundingClientRect()
          const text = (element as unknown as Measured).firstElementChild!
          return {
            radius: Number.parseFloat(style.borderTopLeftRadius),
            whiteSpace: style.whiteSpace,
            height: box.height,
            left: box.left,
            right: box.right,
            cut: text.scrollWidth > text.clientWidth,
          }
        })
        assert.isAtLeast(shape.radius, shape.height / 2, `${mode}: the badge stays rounded-full`)
        assert.equal(shape.whiteSpace, 'nowrap')
        assert.isTrue(shape.cut, `${mode}: the long name is cut inside its badge`)
        assert.isAtLeast(shape.left, sizes.frame[0] - 1, `${mode}: the badge starts inside`)
        assert.isAtMost(shape.right, sizes.frame[1] + 1, `${mode}: the badge ends inside`)
        await badge.hover()
        const tooltip = page.getByRole('tooltip')
        await tooltip.waitFor({ state: 'attached' })
        const tip = await tooltip.textContent()
        assert.equal(tip?.trim(), roleName)
        await mkdir(app.makePath('../../.work/screenshots'), { recursive: true })
        await page.screenshot({
          path: app.makePath(`../../.work/screenshots/admin-users-long-values-${mode}.png`),
        })
        await page.close()
      }
    } finally {
      await knex()('settings')
        .where({ key: 'preference.shell.theme', scope: 'user', scope_id: String(admin.id) })
        .delete()
      await knex()('user_roles').where('user_id', wide.id).delete()
      await knex()('user_org_units').where('user_id', wide.id).delete()
      await knex()('users').where('id', wide.id).delete()
      await knex()('roles').where('id', role.id).delete()
      await knex()('org_units').where('id', unit.id).delete()
    }
  })

  test('long dialogs keep the header and footer fixed while the body scrolls with a visible scrollbar', async ({
    browserContext,
    visit,
    assert,
  }) => {
    type Box = {
      scrollTop: number
      scrollHeight: number
      clientHeight: number
      offsetWidth: number
      clientWidth: number
    }
    const theme = (value: string) => ({
      key: 'preference.shell.theme',
      scope: 'user',
      scope_id: String(admin.id),
      value: JSON.stringify(value),
    })
    const viewports = [
      { name: 'desktop', width: 1440, height: 900 },
      { name: 'mobile', width: 375, height: 812 },
    ]
    try {
      await browserContext.loginAs(admin)
      for (const mode of ['light', 'dark'] as const) {
        await knex()('settings')
          .insert(theme(mode))
          .onConflict(['key', 'scope', 'scope_id'])
          .merge()
        for (const viewport of viewports) {
          const label = `${mode} ${viewport.name}`
          const page = await visit('/admin/setup')
          await page.setViewportSize({ width: viewport.width, height: viewport.height })
          assert.equal(
            await page.evaluate<boolean>('document.documentElement.classList.contains("dark")'),
            mode === 'dark'
          )
          const surfaces = [
            { open: 'إعداد الدخول الخارجي', title: 'الدخول الخارجي — اختياري', close: 'إغلاق' },
            { open: 'إعداد البريد', title: 'إعداد البريد', close: 'إلغاء' },
          ]
          for (const surface of surfaces) {
            await page.getByRole('button', { name: surface.open, exact: true }).click()
            const dialog = page.getByRole('dialog', { name: surface.title })
            await dialog.waitFor()
            // The body is a shadcn Scroll Area (ADR 055); its viewport is what scrolls.
            const body = dialog.locator(
              '[data-long-dialog-body] > [data-slot="scroll-area-viewport"]'
            )
            const bar = dialog.locator(
              '[data-long-dialog-body] > [data-slot="scroll-area-scrollbar"]'
            )
            const header = dialog.getByRole('heading', { name: surface.title })
            const footer = dialog.locator('[data-slot="long-dialog-footer"]')
            const metrics = () =>
              body.evaluate((element) => {
                const box = element as unknown as Box
                return {
                  scrollTop: box.scrollTop,
                  scrollHeight: box.scrollHeight,
                  clientHeight: box.clientHeight,
                  offsetWidth: box.offsetWidth,
                  clientWidth: box.clientWidth,
                }
              })
            const before = await metrics()
            // The scrollbar stays on screen while idle, with a visible thumb, in both themes.
            await bar.waitFor()
            const thumb = await page.evaluate<{ width: number; color: string }>(`(() => {
              const bar = document.querySelector('[role=dialog] [data-long-dialog-body] > [data-slot="scroll-area-scrollbar"]')
              const color = getComputedStyle(bar.querySelector('[data-slot="scroll-area-thumb"]')).backgroundColor
              return { width: bar.getBoundingClientRect().width, color }
            })()`)
            assert.isAbove(thumb.width, 0, `${label}: scrollbar width`)
            assert.notInclude(['rgba(0, 0, 0, 0)', 'transparent'], thumb.color, `${label}: thumb`)
            // Measure after the opening animation: the box stops changing between frames.
            const settled = async (locator: typeof header) => {
              let previous = JSON.stringify(await locator.boundingBox())
              for (let attempt = 0; attempt < 50; attempt++) {
                await page.waitForTimeout(50)
                const next = JSON.stringify(await locator.boundingBox())
                if (next === previous)
                  return JSON.parse(next) as NonNullable<
                    Awaited<ReturnType<typeof locator.boundingBox>>
                  >
                previous = next
              }
              throw new Error(`${label}: the dialog kept moving`)
            }
            const headerBefore = await settled(header)
            const footerBefore = await settled(footer)
            assert.isAtMost(
              footerBefore.y + footerBefore.height,
              viewport.height,
              `${label}: footer on screen`
            )
            assert.isAtLeast(headerBefore.y, 0, `${label}: header on screen`)
            if (surface.open === 'إعداد الدخول الخارجي') {
              // This guide is taller than the dialog on both screens: only the body moves.
              assert.isAbove(
                before.scrollHeight,
                before.clientHeight,
                `${label}: ${surface.title} overflows`
              )
              await body.hover()
              await page.mouse.wheel(0, 2000)
              let after = await metrics()
              for (let attempt = 0; attempt < 20 && after.scrollTop === 0; attempt++) {
                await page.waitForTimeout(50)
                after = await metrics()
              }
              assert.isAbove(after.scrollTop, 0, `${label}: body scrolled`)
              assert.deepEqual(await header.boundingBox(), headerBefore, `${label}: header stayed`)
              assert.deepEqual(await footer.boundingBox(), footerBefore, `${label}: footer stayed`)
            }
            await footer.getByRole('button', { name: surface.close, exact: true }).click()
            await dialog.waitFor({ state: 'hidden' })
          }
          await page.close()
        }
      }
    } finally {
      await knex()('settings')
        .where({ key: 'preference.shell.theme', scope: 'user', scope_id: String(admin.id) })
        .delete()
    }
  })

  test('the mail settings dialog closes at once until a value differs from the saved one', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin)
    for (const size of [
      { width: 1440, height: 900 },
      { width: 375, height: 812 },
    ]) {
      const page = await visit('/admin/settings/mail')
      await page.setViewportSize(size)
      const dialog = page.getByRole('dialog', { name: 'إعداد البريد' })
      const confirmClose = page.getByRole('dialog', { name: 'إغلاق النموذج؟' })
      const provider = dialog.getByRole('combobox', { name: 'مزود البريد' })
      const theme = await page.evaluate<string>(
        'document.documentElement.classList.contains("dark") ? "dark" : "light"'
      )
      const shot = async (name: string) =>
        page.screenshot({
          path: join(await screenshotDir(), `mail-${name}-${size.width}-${theme}.png`),
          fullPage: true,
        })
      // No horizontal scroll on the tab, phones included.
      assert.isAtMost(
        await page.evaluate<number>(
          'document.documentElement.scrollWidth - document.documentElement.clientWidth'
        ),
        0
      )
      await shot('tab')
      const host = dialog.getByLabel('خادم SMTP', { exact: true })
      const password = dialog.getByLabel('كلمة المرور', { exact: true })
      const open = async () => {
        await page.getByRole('button', { name: 'إعداد البريد', exact: true }).click()
        await dialog.waitFor()
      }
      const choose = async (name: string) => {
        await provider.click()
        await page.getByRole('option', { name, exact: true }).click()
        // Let the list close first, or it takes the next Escape for itself.
        await page.getByRole('listbox').waitFor({ state: 'detached' })
        const chosen = await provider.textContent()
        assert.equal(chosen?.trim(), name)
      }
      const closesAtOnce = async () => {
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'hidden' })
        assert.equal(await confirmClose.count(), 0)
      }
      const asksFirst = async () => {
        await page.keyboard.press('Escape')
        await confirmClose.waitFor()
        await confirmClose.getByRole('button', { name: 'متابعة التحرير' }).click()
        await confirmClose.waitFor({ state: 'hidden' })
      }
      await open()
      await dialog.evaluate(
        async (element: { getAnimations(): { finished: Promise<unknown> }[] }) => {
          await Promise.all(element.getAnimations().map((animation) => animation.finished))
        }
      )
      await shot('dialog')
      const first = (await provider.textContent())!.trim()
      // Unchanged: the footer's «إلغاء» closes at once.
      await dialog
        .locator('[data-slot="long-dialog-footer"]')
        .getByRole('button', { name: 'إلغاء', exact: true })
        .click()
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await confirmClose.count(), 0)
      // Another provider asks; going back to the first provider is clean again.
      await open()
      await choose('SendGrid')
      await asksFirst()
      await choose(first)
      await closesAtOnce()
      // Typing and restoring a value is clean; a typed password is a change.
      await open()
      const original = await host.inputValue()
      await host.fill('smtp.example.com')
      await asksFirst()
      await host.fill(original)
      await closesAtOnce()
      await open()
      await password.fill('x')
      await asksFirst()
      await password.fill('')
      await closesAtOnce()
      await page.close()
    }
  })

  test('a dialog that saves and stays open compares with what it saved', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin)
    const page = await visit('/admin/settings/mail')
    await page.setViewportSize({ width: 1440, height: 900 })
    // The settings are stored and the password is refused: the dialog stays open, the error
    // names what was kept. (Answered here so the test needs no reachable mail server.)
    await page.route('**/admin/settings/mail', (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
        : route.fallback()
    )
    await page.route('**/admin/settings/mail/password', (route) =>
      route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ errors: [{ message: 'كلمة مرور مرفوضة في الاختبار.' }] }),
      })
    )
    const dialog = page.getByRole('dialog', { name: 'إعداد البريد' })
    const confirmClose = page.getByRole('dialog', { name: 'إغلاق النموذج؟' })
    await page.getByRole('button', { name: 'إعداد البريد', exact: true }).click()
    await dialog.waitFor()
    const host = dialog.getByLabel('خادم SMTP', { exact: true })
    const password = dialog.getByLabel('كلمة المرور', { exact: true })
    await host.fill('smtp.saved-in-dialog.test')
    await dialog.getByLabel('اسم المرسل', { exact: true }).fill('نظام الاختبار')
    await dialog.getByLabel('عنوان المرسل', { exact: true }).fill('no-reply@example.test')
    await password.fill('refused-password')
    await dialog.getByRole('button', { name: 'حفظ', exact: true }).click()
    await dialog.getByText('حُفظ الإعداد، وتعذر حفظ كلمة المرور', { exact: false }).waitFor()
    // The typed password is still unsaved, so closing asks.
    await page.keyboard.press('Escape')
    await confirmClose.waitFor()
    await confirmClose.getByRole('button', { name: 'متابعة التحرير' }).click()
    await confirmClose.waitFor({ state: 'hidden' })
    // Without the password, what remains is the host just saved: closing does not ask.
    await password.fill('')
    assert.equal(await host.inputValue(), 'smtp.saved-in-dialog.test')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await confirmClose.count(), 0)
  })
})
