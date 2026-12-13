import { test } from '@japa/runner'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/**
 * The test client's sign-in is deterministic (tests/helpers/browser_sessions.ts). Without it,
 * shard 3 failed now and then: a page opened as a guest after `loginAs`, because the session
 * cookie arrived after the first request, or a previous user's page set a guest cookie.
 */
test.group('Signing in a browser context for a test', (group) => {
  let first: UiActor
  let second: UiActor
  group.setup(async () => {
    first = await seedActor([{ subject: 'orders', action: 'view' }], { fullName: 'أمل الأولى' })
    second = await seedActor([{ subject: 'orders', action: 'view' }], {
      fullName: 'باسل الثاني',
    })
  })

  test('loginAs returns with the session cookie already in the context', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(first.user)
    const cookies = await browserContext.cookies()
    assert.isTrue(cookies.some((cookie) => cookie.name === 'adonis-session'))
    // The very first request carries it: the page opens signed in, not on the sign-in page.
    const page = await visit('/')
    assert.notEqual(new URL(page.url()).pathname, '/login')
    await page.getByRole('button', { name: 'قائمة الحساب' }).first().waitFor()
  })

  test('switching users closes the previous user’s pages, so none of them signs the next out', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(first.user)
    const before = await visit('/')
    await before.getByRole('button', { name: 'قائمة الحساب' }).first().waitFor()
    await browserContext.clearCookies()
    assert.isTrue(before.isClosed())
    await browserContext.loginAs(second.user)
    const after = await visit('/')
    const menu = after.getByRole('button', { name: 'قائمة الحساب' }).first()
    await menu.waitFor()
    await menu.click()
    await after.getByText('باسل الثاني').first().waitFor()
  })
})
