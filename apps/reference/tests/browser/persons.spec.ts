import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import limiter from '@adonisjs/limiter/services/main'
import User from '#models/user'
import UserInvitationNotification from '#mails/user_invitation_notification'
import { seedActor } from '#tests/helpers/ui_fixtures'

const knex = () => db.connection().getWriteClient()

/** ADR 058: «إضافة شخص», the state badge, «تفعيل الدخول» and «إيقاف الدخول» dialogs. */
test.group('Persons in the users screens', (group) => {
  group.each.setup(async () => {
    await limiter.clear(['memory'])
  })

  test('an administrator adds a person, invites them to sign in, and stops a sign-in', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const admin = await seedActor([{ subject: 'all', action: 'manage' }], {
      fullName: 'مدير الأشخاص',
    })
    const name = `فني المختبر ${randomUUID().slice(0, 6)}`
    await browserContext.loginAs(admin.user)
    const page = await visit('/admin/users')

    await page.getByRole('button', { name: 'إضافة شخص', exact: true }).click()
    const adding = page.getByRole('dialog', { name: 'إضافة شخص' })
    await adding.waitFor()
    assert.include(page.url(), 'person=new')
    await adding.getByLabel('الاسم الكامل').fill(name)
    await adding.getByRole('button', { name: 'إضافة الشخص', exact: true }).click()
    await page.waitForURL(/\/admin\/users\/\d+$/)
    const id = Number(new URL(page.url()).pathname.split('/').pop())
    await page.getByRole('heading', { name, exact: true }).waitFor()
    await page.getByText('بلا دخول', { exact: true }).first().waitFor()
    const stored = await knex()('users').where('id', id).first()
    assert.isFalse(stored.sign_in_enabled)
    assert.isNull(stored.email)
    // Without sign-in there are no sessions to end and no account to impersonate; «تفعيل
    // الدخول» sits beside the state badge, not among the sensitive actions.
    const danger = page.locator('[data-slot="card"]').filter({ hasText: 'إجراءات حساسة' })
    await danger.waitFor()
    for (const hidden of ['إنهاء الجلسات', 'انتحال الحساب', 'تفعيل الدخول'])
      assert.equal(
        await danger.getByRole('button', { name: hidden, exact: true }).count(),
        0,
        hidden
      )
    assert.equal(await page.getByRole('button', { name: 'تفعيل الدخول', exact: true }).count(), 1)

    // «تفعيل الدخول»: the person has no e-mail yet, so the inviter types it.
    const { mails } = mail.fake()
    try {
      await page.getByRole('button', { name: 'تفعيل الدخول', exact: true }).click()
      const activating = page.getByRole('dialog', { name: `تفعيل دخول ${name}` })
      await activating.waitFor()
      const email = `person-${randomUUID()}@example.test`
      await activating.getByLabel('البريد الإلكتروني').fill(email)
      await activating.getByRole('button', { name: 'إرسال الدعوة', exact: true }).click()
      await page.getByText('أُرسلت دعوة تفعيل الدخول بالبريد.', { exact: false }).first().waitFor()
      await activating.waitFor({ state: 'hidden' })
      await page.getByText('مدعو', { exact: true }).first().waitFor()
      const sent = mails.sent((entry) => entry instanceof UserInvitationNotification)
      assert.lengthOf(sent, 1)
    } finally {
      mail.restore()
    }

    // «إيقاف الدخول» for someone who signs in: they keep their roles and units.
    const worker = await User.create({
      fullName: 'موظف الاستقبال',
      email: `worker-${randomUUID()}@example.test`,
      password: 'worker-password-123',
    })
    const shown = await visit(`/admin/users/${worker.id}`)
    await shown.getByText('الدخول مفعّل', { exact: true }).first().waitFor()
    for (const offered of ['إنهاء الجلسات', 'انتحال الحساب'])
      assert.equal(await shown.getByRole('button', { name: offered, exact: true }).count(), 1)
    await shown.getByRole('button', { name: 'إيقاف الدخول', exact: true }).click()
    const confirm = shown.getByRole('alertdialog').or(shown.getByRole('dialog'))
    await confirm.getByRole('button', { name: 'إيقاف الدخول', exact: true }).click()
    await shown.getByText('بلا دخول', { exact: true }).first().waitFor()
    assert.isFalse(
      await knex()('users')
        .where('id', worker.id)
        .first()
        .then((value) => value.sign_in_enabled)
    )
    assert.equal(await shown.getByRole('button', { name: 'إيقاف الدخول', exact: true }).count(), 0)
  })
})
