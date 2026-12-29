import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { Assert } from '@japa/assert'
import type { Locator, Page } from 'playwright'
import adulaConfig from '#config/adula'
import { adula } from '#services/adula'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

const knex = () => db.connection().getWriteClient()
const day = (days = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: adulaConfig.timeZone }).format(
    Date.now() + days * 86400000
  )

/** What the page reports about one Table: its Scroll Area, its bar and what wraps it. */
type TableState = {
  overflow: number
  native: string
  wrapperScrolls: boolean
  nativeScrollers: number
  thumb: string | null
  token: string
}

/**
 * Measures the Table that `find` (an expression in the page) returns. Runs in the page through
 * evaluate(); the server tsconfig has no DOM lib.
 * `nativeScrollers` counts the ancestors that overflow sideways with the browser's own bar.
 */
const measure = (find: string, token: string) => `(() => {
  const table = ${find}
  const container = table.closest('[data-slot="table-container"]')
  const viewport = container.querySelector(':scope > [data-slot="scroll-area-viewport"]')
  const probe = document.createElement('span')
  probe.style.backgroundColor = 'var(--${token})'
  document.body.append(probe)
  const color = getComputedStyle(probe).backgroundColor
  probe.remove()
  const thumb = container.querySelector(
    '[data-slot="scroll-area-scrollbar"][data-orientation="horizontal"] [data-slot="scroll-area-thumb"]'
  )
  const scrolls = (element) =>
    ['auto', 'scroll'].includes(getComputedStyle(element).overflowX) &&
    getComputedStyle(element).scrollbarWidth !== 'none'
  const ancestors = []
  for (let element = container.parentElement; element; element = element.parentElement)
    ancestors.push(element)
  return {
    overflow: viewport.scrollWidth - viewport.clientWidth,
    native: getComputedStyle(viewport).scrollbarWidth,
    wrapperScrolls: scrolls(container.parentElement),
    nativeScrollers: ancestors.filter(
      (element) => scrolls(element) && element.scrollWidth > element.clientWidth
    ).length,
    thumb: thumb ? getComputedStyle(thumb).backgroundColor : null,
    token: color,
  }
})()`

test.group('Wide tables scroll inside their own Scroll Area (#313)', (group) => {
  let admin: UiActor
  let theme: 'light' | 'dark' = 'light'

  async function setTheme(next: 'light' | 'dark') {
    theme = next
    const where = { key: 'preference.shell.theme', scope: 'user', scope_id: String(admin.user.id) }
    await knex()('settings').where(where).delete()
    await knex()('settings').insert({ ...where, value: JSON.stringify(next) })
  }

  async function open(page: Page, url: string) {
    await page.goto(url)
    await page.locator(theme === 'dark' ? 'html.dark' : 'html:not(.dark)').waitFor({
      state: 'attached',
    })
  }

  /**
   * The Table scrolls sideways in its Scroll Area with the themed bar, and no plain
   * overflow-x-auto element wraps it.
   */
  async function assertScrollsItself(
    page: Page,
    table: Locator,
    find: string,
    label: string,
    token: string,
    assert: Assert
  ) {
    await table.waitFor()
    const where = `${label}, ${theme}`
    let state = await page.evaluate<TableState>(measure(find, token))
    assert.isAbove(state.overflow, 0, `${where}: the columns overflow`)
    // Radix shows a type="auto" bar once it has measured the overflow, a moment later.
    // (waitForFunction evaluates a string, which the page's CSP refuses; evaluate() does not.)
    for (let tries = 0; state.thumb === null && tries < 50; tries++) {
      await page.waitForTimeout(100)
      state = await page.evaluate<TableState>(measure(find, token))
    }
    // The parent is not a native scroller: the leftover wrapper is gone (#313).
    assert.isFalse(state.wrapperScrolls, `${where}: overflow-x-auto wrapper`)
    assert.deepEqual([state.native, state.nativeScrollers], ['none', 0], `${where}: native bar`)
    // The drawn bar is the Scroll Area's, in the surface's theme token.
    assert.equal(state.thumb, state.token, `${where}: themed bar`)
  }

  group.setup(async () => {
    admin = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'مدير الجداول' })
    const delegator = await seedActor([{ subject: 'orders', action: 'view' }], {
      orgUnitId: admin.orgUnitId,
      fullName: 'صاحبة الموافقات للجداول',
    })
    const delegate = await seedActor([{ subject: 'orders', action: 'view' }], {
      orgUnitId: admin.orgUnitId,
      fullName: 'المفوَّض إليه للجداول',
    })
    // An administrator delegates for someone else, so any active user may be the delegate.
    await adula().delegations.create(
      {
        delegatorId: delegator.user.id,
        delegateId: delegate.user.id,
        startsOn: day(),
        endsOn: day(3),
        note: 'تفويض لاختبار الجداول العريضة',
      },
      admin.user.id
    )
    // A failed run writes a long error message into the history Dialog's table. An earlier
    // spec may leave a queued run of this job (no worker runs in the test process), which
    // the open-run unique index would refuse, so its runs start from none.
    await knex()('sync_job_runs').where('job', 'sync:fixture-failing').del()
    const runs = adula().syncJobs
    const queued = await runs.queue('sync:fixture-failing', 'manual', admin.user.id)
    let run = await runs.runNext()
    while (run && run.id !== queued.id) run = await runs.runNext()
    return async () => {
      await knex()('settings')
        .where({ key: 'preference.shell.theme', scope: 'user', scope_id: String(admin.user.id) })
        .delete()
    }
  })

  test('role permissions, delegations and the sync history scroll sideways with the themed bar, in both themes', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(admin.user)
    const page = await visit('/')
    await page.setViewportSize({ width: 480, height: 800 })
    for (const next of ['light', 'dark'] as const) {
      await setTheme(next)

      await open(page, `/admin/roles/${admin.roleId}`)
      const matrix = page.locator('table', {
        has: page.getByRole('button', { name: /^سماح: / }),
      })
      await assertScrollsItself(
        page,
        matrix,
        `[...document.querySelectorAll('table')].find((table) =>
          table.querySelector('button[aria-label^="سماح: "]'))`,
        'role permissions',
        'border',
        assert
      )

      await open(page, '/admin/delegations')
      await assertScrollsItself(
        page,
        page.getByRole('table', { name: 'تفويضات الموافقات' }),
        `document.querySelector('table[aria-label="تفويضات الموافقات"]')`,
        'delegations',
        'border',
        assert
      )

      await open(page, '/admin/jobs')
      await page.getByRole('button', { name: 'سجل تشغيل مزامنة تجريبية فاشلة' }).click()
      const dialog = page.getByRole('dialog', { name: 'سجل التشغيل' })
      await dialog.locator('tbody tr').first().waitFor()
      await assertScrollsItself(
        page,
        dialog.locator('table'),
        `document.querySelector('[role="dialog"] table')`,
        'sync history',
        // A long dialog draws every thumb in the muted text token (long-dialog.tsx).
        'muted-foreground',
        assert
      )
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
    }
  })
})
