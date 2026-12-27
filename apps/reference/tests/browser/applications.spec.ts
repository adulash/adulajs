import { test } from '@japa/runner'
import { join } from 'node:path'
import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import { seedActor, screenshotDir, type UiActor } from '#tests/helpers/ui_fixtures'

const knex = () => db.connection().getWriteClient()
const theme = process.env.ADULA_TEST_THEME ?? 'light'

/**
 * Applications as one sidebar entry with their tabs in the page (#217): the suppliers example
 * declares «مواعيد المراجعة» (`pages`), orders it before the suppliers list, the
 * categories and the visits (`tabs`), and leaves the
 * evaluations list out (`nav: false`) because the page shows it.
 */
test.group('Application pages and tabs in the browser (#217)', (group) => {
  let admin: UiActor
  let reader: UiActor
  group.setup(async () => {
    admin = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'مدير التطبيقات' })
    // Suppliers only: the evaluations page and its tab are not this role's.
    reader = await seedActor([{ subject: 'suppliers', action: 'view' }], {
      fullName: 'قارئ الموردين',
      level: 0,
      orgUnitId: admin.orgUnitId,
    })
    const actor = await adula().actors.load(admin.user.id)
    const supplier = await adula().resources.save('suppliers', actor, {
      code: `SUP-${String(Date.now() % 10_000).padStart(4, '0')}`,
      name: 'مورد المراجعات',
      commercialRegister: '1010123456',
      orgUnitId: admin.orgUnitId,
    })
    await adula().resources.save('supplier_evaluations', actor, {
      supplierId: Number(supplier.id),
      evaluatedOn: '2026-01-15',
      nextReviewOn: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
    })
  })
  group.each.setup(async () => {
    await knex().from('settings').where('scope', 'user').whereLike('key', 'preference.%').delete()
  })

  test('the application is one sidebar entry; its page and lists are tabs inside the page', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin.user)
    const page = await visit('/')
    await page.setViewportSize({ width: 1440, height: 900 })
    const sidebar = page.locator('#workspace-sidebar')
    // One entry per application, each opening its first tab; no sub-items and no group toggles.
    const applications = adula().resources.applications(await adula().actors.load(admin.user.id))
    const entries = sidebar.locator('a[data-module]')
    await entries.first().waitFor()
    assert.equal(await entries.count(), applications.length)
    for (const application of applications)
      assert.equal(
        await sidebar.locator(`a[data-module="${application.name}"]`).getAttribute('href'),
        application.href
      )
    assert.equal(await sidebar.locator('[data-slot=collapsible-trigger]').count(), 0)
    // The evaluations list is shown by the page, never as its own entry or tab.
    assert.equal(await page.locator('a[href="/resources/supplier_evaluations"]').count(), 0)

    const entry = sidebar.locator('a[data-module="suppliers"]')
    assert.equal(await entry.getAttribute('href'), '/suppliers/reviews')
    await entry.click()
    await page.waitForURL((url) => url.pathname === '/suppliers/reviews')
    await page.getByRole('heading', { level: 1, name: 'مواعيد المراجعة' }).waitFor()
    await page.getByRole('cell', { name: 'مورد المراجعات' }).waitFor()
    assert.equal(await entry.getAttribute('aria-current'), 'page')
    const tabs = page.getByRole('tablist', { name: 'صفحات التطبيق: الموردون' })
    assert.deepEqual(await tabs.getByRole('tab').allTextContents(), [
      'مواعيد المراجعة',
      'الموردون',
      'فئات التوريد',
      'زيارات الموردين',
    ])
    assert.equal(
      await tabs.getByRole('tab', { name: 'مواعيد المراجعة' }).getAttribute('aria-selected'),
      'true'
    )
    await page.screenshot({ path: join(await screenshotDir(), `applications-page-${theme}.png`) })

    // Each tab opens its own address, stays selected there, and the entry stays current.
    for (const [name, href] of [
      ['زيارات الموردين', '/resources/supplier_visits'],
      ['فئات التوريد', '/resources/supply_categories'],
      ['الموردون', '/resources/suppliers'],
      ['مواعيد المراجعة', '/suppliers/reviews'],
    ] as const) {
      await tabs.getByRole('tab', { name }).click()
      await page.waitForURL((url) => url.pathname === href)
      const tab = tabs.getByRole('tab', { name })
      for (const started = Date.now(); (await tab.getAttribute('aria-selected')) !== 'true';) {
        if (Date.now() - started > 5_000)
          assert.equal(await tab.getAttribute('aria-selected'), 'true', href)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.equal(
        await page.getByRole('tabpanel').getAttribute('aria-labelledby'),
        await tab.getAttribute('id')
      )
      assert.equal(await entry.getAttribute('aria-current'), 'page', href)
      if (href === '/resources/suppliers')
        await page.screenshot({
          path: join(await screenshotDir(), `applications-list-tab-${theme}.png`),
        })
    }
    // A record of the page opens in its dialog over the page; the application and its tab
    // stay current behind it, though the dialog's address is the record's.
    await page
      .getByRole('row', { name: /مورد المراجعات/ })
      .getByRole('link', { name: /عرض السجل/ })
      .click()
    await page.getByRole('dialog').waitFor()
    await page.waitForURL((url) => url.pathname.startsWith('/resources/supplier_evaluations/'))
    // The modal hides the page from the accessibility tree, so the row is read by its markup.
    assert.equal(
      await page
        .locator('[data-app-tabs] a[role=tab][href="/suppliers/reviews"]')
        .getAttribute('aria-selected'),
      'true'
    )
    assert.equal(await entry.getAttribute('aria-current'), 'page')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    assert.equal(new URL(page.url()).pathname, '/suppliers/reviews')
  })

  test('a page shows only to the role its resource and action name; the route refuses others', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(reader.user)
    const page = await visit('/')
    await page.setViewportSize({ width: 1440, height: 900 })
    const entry = page.locator('#workspace-sidebar a[data-module="suppliers"]')
    // Without the page, the entry opens the first tab the role has: the suppliers list.
    assert.equal(await entry.getAttribute('href'), '/resources/suppliers')
    assert.equal(await page.locator('a[href="/suppliers/reviews"]').count(), 0)
    await entry.click()
    await page.waitForURL((url) => url.pathname === '/resources/suppliers')
    // A single tab needs no row of tabs.
    assert.equal(await page.locator('[data-app-tabs]').count(), 0)
    const response = await page.request.get('/suppliers/reviews', {
      headers: { Accept: 'application/json' },
    })
    assert.equal(response.status(), 403)
  })

  test('a phone shows one entry per application and the tabs under the header', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin.user)
    const page = await visit('/suppliers/reviews')
    await page.setViewportSize({ width: 375, height: 812 })
    const phone = page.getByRole('navigation', { name: 'التنقل على الجوال' })
    const current = phone.getByRole('link', { name: 'الموردون', exact: true })
    assert.equal(await current.getAttribute('aria-current'), 'page')
    assert.equal(await phone.getByRole('link', { name: 'فئات التوريد' }).count(), 0)
    const tabs = page.getByRole('tablist', { name: 'صفحات التطبيق: الموردون' })
    await page.assertVisible(tabs)
    await tabs.getByRole('tab', { name: 'الموردون' }).click()
    await page.waitForURL((url) => url.pathname === '/resources/suppliers')
    await page.screenshot({ path: join(await screenshotDir(), `applications-phone-${theme}.png`) })
  })
  test('an application links to another application in its tab row (#239)', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin.user)
    const page = await visit('/suppliers/reviews')
    await page.setViewportSize({ width: 1440, height: 900 })
    // The shortcut closes the tab row, apart from the tabs: it is a link, not a tab.
    const links = page.getByRole('navigation', { name: 'اختصارات إلى تطبيقات أخرى' })
    const orders = links.getByRole('link', { name: 'الطلبات', exact: true })
    await orders.waitFor()
    assert.deepEqual(await links.getByRole('link').allTextContents(), [
      'الطلبات',
      'إيصالات الطلبات',
    ])
    assert.equal(
      await links.getByRole('link', { name: 'إيصالات الطلبات' }).getAttribute('href'),
      '/resources/order_receipts'
    )
    assert.equal(await page.locator('[data-app-tabs-row] [data-app-links]').count(), 1)
    assert.equal(await page.getByRole('tab', { name: 'الطلبات' }).count(), 0)
    const [target] = adula()
      .resources.applications(await adula().actors.load(admin.user.id))
      .filter((application) => application.name === 'orders')
    assert.equal(await orders.getAttribute('href'), target.href)
    await page.screenshot({ path: join(await screenshotDir(), `applications-links-${theme}.png`) })
    // On a phone the shortcuts take their own line under the tabs: nothing scrolls sideways
    // and the current tab stays in view.
    await page.setViewportSize({ width: 375, height: 812 })
    await page.locator('[data-app-links]').waitFor()
    assert.isTrue(
      await page.evaluate(() => {
        const view = globalThis as unknown as {
          innerWidth: number
          document: { documentElement: { scrollWidth: number } }
        }
        return view.document.documentElement.scrollWidth <= view.innerWidth
      })
    )
    await page.assertVisible(page.getByRole('tab', { name: 'مواعيد المراجعة' }))
    const [tabsBox, linksBox] = await Promise.all([
      page.getByRole('tablist').boundingBox(),
      page.locator('[data-app-links]').boundingBox(),
    ])
    assert.isAbove(linksBox!.y, tabsBox!.y + tabsBox!.height - 1)
    await page.screenshot({
      path: join(await screenshotDir(), `applications-links-phone-${theme}.png`),
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    // It opens the other application, which becomes the current sidebar entry.
    await orders.click()
    await page.waitForURL((url) => url.pathname === target.href)
    const entry = page.locator('#workspace-sidebar a[data-module="orders"]')
    for (const started = Date.now(); (await entry.getAttribute('aria-current')) !== 'page';) {
      if (Date.now() - started > 5_000)
        assert.equal(await entry.getAttribute('aria-current'), 'page')
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    // A role that may not open orders gets no shortcut: the reader's suppliers page has none.
    await browserContext.clearCookies()
    await browserContext.loginAs(reader.user)
    const readerPage = await visit('/resources/suppliers')
    await readerPage.getByRole('heading', { level: 1 }).first().waitFor()
    assert.equal(await readerPage.locator('[data-app-links]').count(), 0)
    assert.equal(await readerPage.locator('a[href="/resources/orders"]').count(), 0)
  })
})
