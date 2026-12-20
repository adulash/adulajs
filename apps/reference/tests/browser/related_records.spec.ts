import { test } from '@japa/runner'
import { join } from 'node:path'
import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import { screenshotDir, seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/** What the deferred-props probe of the «رجوع» test reads in the page. */
type Probe = { __deferred: { held: number; settled: number }; history: { length: number } }

/**
 * Related records (ADR 060) in the record dialog: a supplier's dialog lists its newest
 * evaluations, a row opens its evaluation, «عرض الكل» opens the evaluations list filtered to
 * the supplier with a removable chip, and «إضافة سجل» opens the form linked to the supplier.
 * Light and dark, desktop and phone.
 */
test.group('Related records in the record dialog (ADR 060)', (group) => {
  let evaluator: UiActor
  let supplierId: number
  let supplierName: string
  const notes: string[] = []

  group.setup(async () => {
    evaluator = await seedActor(
      [
        { subject: 'supplier_evaluations', action: 'manage' },
        { subject: 'suppliers', action: 'view' },
      ],
      { fullName: 'مقيّم الموردين' }
    )
    supplierName = `مورد السجلات المرتبطة ${evaluator.user.id}`
    const saved = await adula().resources.systemSave(
      'suppliers',
      {
        code: 'SUP-0604',
        name: supplierName,
        commercialRegister: '1010654321',
        orgUnitId: evaluator.orgUnitId,
      },
      undefined,
      { actorId: evaluator.user.id }
    )
    supplierId = Number(saved.id)
    for (let index = 1; index <= 12; index++) {
      notes.push(`تقييم رقم ${index}`)
      await adula().resources.systemSave(
        'supplier_evaluations',
        { supplierId, evaluatedOn: new Date().toISOString().slice(0, 10), notes: notes.at(-1) },
        undefined,
        { actorId: evaluator.user.id }
      )
    }
  })

  group.teardown(async () => {
    await db.from('supplier_evaluations').where('supplier_id', supplierId).delete()
    await db.from('suppliers').where('id', supplierId).delete()
    await db
      .from('settings')
      .where({ key: 'preference.shell.theme', scope: 'user', scope_id: String(evaluator.user.id) })
      .delete()
  })

  const theme = (mode: 'light' | 'dark') =>
    db
      .table('settings')
      .insert({
        key: 'preference.shell.theme',
        scope: 'user',
        scope_id: String(evaluator.user.id),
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
      test(`the supplier dialog lists its newest evaluations (${mode}, ${size.name})`, async ({
        browserContext,
        visit,
        assert,
      }) => {
        await theme(mode)
        await browserContext.loginAs(evaluator.user)
        const page = await visit(`/resources/suppliers/${supplierId}`)
        await page.setViewportSize({ width: size.width, height: size.height })
        assert.equal(
          await page.evaluate<boolean>('document.documentElement.classList.contains("dark")'),
          mode === 'dark'
        )
        const dialog = page.getByRole('dialog')
        const section = dialog.getByRole('region', { name: 'التقييمات', exact: true })
        await section.waitFor()
        await page.assertVisible(section.getByText('أحدث 10 سجلات', { exact: true }))
        // Newest first, ten rows, the supplier column left out as it is the dialog's record.
        assert.equal(await section.locator('tbody tr').count(), 10)
        assert.equal(await section.getByRole('columnheader', { name: 'المورد' }).count(), 0)
        await section.scrollIntoViewIfNeeded()
        // The section stays inside the dialog: no horizontal overflow of the page.
        assert.isAtMost(
          await page.evaluate<number>('document.documentElement.scrollWidth'),
          size.width + 1
        )
        await page.screenshot({
          path: join(await screenshotDir(), `related-records-${size.name}-${mode}.png`),
        })
      })

  test('a row opens its evaluation, «عرض الكل» filters the list and the chip removes it', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await theme('light')
    await browserContext.loginAs(evaluator.user)
    const page = await visit(`/resources/suppliers/${supplierId}`)
    const section = page.getByRole('region', { name: 'التقييمات', exact: true })
    await section.waitFor()
    await section.locator('tbody tr').first().getByRole('link').click()
    await page.waitForURL(/\/resources\/supplier_evaluations\/\d+$/)
    await page.assertVisible(page.getByText(notes.at(-1)!, { exact: true }))
    // The evaluation's deferred props settle first: a late answer racing Back is the «رجوع»
    // test's case, not this one.
    await page.waitForLoadState('networkidle')

    await page.goBack()
    await section.waitFor()
    await section.getByRole('link', { name: 'عرض الكل', exact: true }).click()
    await page.waitForURL(/\/resources\/supplier_evaluations\?related/)
    const chips = page.getByRole('list', { name: 'التصفية المطبقة' })
    await page.assertVisible(chips.getByText(supplierName))
    await page.getByRole('row').nth(12).waitFor()
    assert.equal(await page.locator('tbody tr[data-row-id]').count(), 12)
    await chips.getByRole('button', { name: 'إزالة تصفية المورد', exact: true }).click()
    await page.waitForURL((url) => !url.search.includes('related'))
    assert.equal(await chips.count(), 0)
  })

  test('over the list, a row swaps the dialog to its evaluation in place', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await theme('light')
    await browserContext.loginAs(evaluator.user)
    const page = await visit(`/resources/suppliers?search=${encodeURIComponent(supplierName)}`)
    await page.getByRole('link', { name: `عرض «SUP-0604 · ${supplierName}»`, exact: true }).click()
    await page.waitForURL(new RegExp(`/resources/suppliers/${supplierId}$`))
    const section = page.getByRole('dialog').getByRole('region', { name: 'التقييمات', exact: true })
    await section.waitFor()
    // The row opens its evaluation in the same dialog: no page visit, the list stays mounted.
    await page.evaluate(() => ((globalThis as unknown as { __kept: boolean }).__kept = true))
    await section.locator('tbody tr').first().getByRole('link').click()
    await page.waitForURL(/\/resources\/supplier_evaluations\/\d+$/)
    await page.getByRole('dialog').getByText(notes.at(-1)!, { exact: true }).waitFor()
    assert.isTrue(await page.evaluate(() => (globalThis as unknown as { __kept?: boolean }).__kept))
    assert.equal(await page.locator('h1', { hasText: 'الموردون' }).count(), 1)
    // Back returns to the supplier's dialog; closing returns to the suppliers list.
    await page.goBack()
    await page.waitForURL(new RegExp(`/resources/suppliers/${supplierId}$`))
    await section.waitFor()
    await page.keyboard.press('Escape')
    await page.waitForURL((url) => url.pathname === '/resources/suppliers')
    assert.equal(await page.getByRole('dialog').count(), 0)
  })

  test('«رجوع» while the evaluation still loads its deferred data stays on the supplier', async ({
    browserContext,
    visit,
    assert,
  }) => {
    // The evaluation's deferred props are held, then delivered at the moment «رجوع» fires:
    // their responses arrive after the user left the evaluation. They must neither show the
    // evaluation again nor add it to the history (the intermittent shard-2 failure).
    await browserContext.addInitScript(`(() => {
      const held = []
      window.__deferred = { held: 0, settled: 0 }
      const open = XMLHttpRequest.prototype.open
      const setHeader = XMLHttpRequest.prototype.setRequestHeader
      const send = XMLHttpRequest.prototype.send
      XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        this.__url = String(url)
        return open.call(this, method, url, ...rest)
      }
      XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
        if (name.toLowerCase() === 'x-inertia-partial-data') this.__partial = true
        return setHeader.call(this, name, value)
      }
      XMLHttpRequest.prototype.send = function (...args) {
        if (this.__partial && this.__url.includes('/resources/supplier_evaluations/')) {
          const load = this.onload
          this.onload = (event) => {
            window.__deferred.held++
            held.push(() => load.call(this, event))
          }
        }
        return send.apply(this, args)
      }
      window.addEventListener('popstate', () => held.splice(0).forEach((deliver) => deliver()))
      // A visit ends with one finish event, also when it is cancelled.
      document.addEventListener('inertia:finish', (event) => {
        if (event.detail.visit.deferredProps) window.__deferred.settled++
      })
    })()`)
    await theme('light')
    await browserContext.loginAs(evaluator.user)
    const page = await visit(`/resources/suppliers/${supplierId}`)
    const section = page.getByRole('region', { name: 'التقييمات', exact: true })
    await section.waitFor()
    // The supplier's own deferred props settle before the evaluation opens.
    await page.waitForFunction(() => (globalThis as unknown as Probe).__deferred.settled >= 2)
    const before = await page.evaluate(() => (globalThis as unknown as Probe).history.length)
    await section.locator('tbody tr').first().getByRole('link').click()
    await page.waitForURL(/\/resources\/supplier_evaluations\/\d+$/)
    await page.waitForFunction(() => (globalThis as unknown as Probe).__deferred.held === 2)

    await page.goBack()
    // Both held responses are delivered by the popstate and their visits end.
    await page.waitForFunction(() => (globalThis as unknown as Probe).__deferred.settled >= 4)
    await section.waitFor()
    assert.match(page.url(), new RegExp(`/resources/suppliers/${supplierId}$`))
    assert.equal(await page.getByText(notes.at(-1)!, { exact: true }).count(), 0)
    // No entry for the evaluation was pushed over the supplier's.
    assert.equal(
      await page.evaluate(() => (globalThis as unknown as Probe).history.length),
      before + 1
    )
  })

  for (const mode of ['light', 'dark'] as const)
    test(`«رجوع» while a late deferred answer resolves the evaluation's page stays on the supplier (${mode})`, async ({
      browserContext,
      visit,
      assert,
    }) => {
      // #280: the evaluation's deferred answers arrive before «رجوع» and pass the response
      // check (#264), but loading the page component for them is held until the user has gone
      // back. They must neither show the evaluation again nor add it to the history.
      await browserContext.addInitScript(`(() => {
        const held = []
        window.__deferred = { held: 0, settled: 0, release: () => held.splice(0).forEach((deliver) => deliver()) }
        const open = XMLHttpRequest.prototype.open
        const setHeader = XMLHttpRequest.prototype.setRequestHeader
        const send = XMLHttpRequest.prototype.send
        XMLHttpRequest.prototype.open = function (method, url, ...rest) {
          this.__url = String(url)
          return open.call(this, method, url, ...rest)
        }
        XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
          if (name.toLowerCase() === 'x-inertia-partial-data') this.__partial = true
          return setHeader.call(this, name, value)
        }
        XMLHttpRequest.prototype.send = function (...args) {
          if (this.__partial && this.__url.includes('/resources/supplier_evaluations/')) {
            const load = this.onload
            this.onload = (event) => {
              window.__deferred.held++
              held.push(() => load.call(this, event))
            }
          }
          return send.apply(this, args)
        }
        document.addEventListener('inertia:finish', (event) => {
          if (event.detail.visit.deferredProps) window.__deferred.settled++
        })
      })()`)
      type Gated = Probe & {
        __deferred: { release: () => void }
        __resolveGate?: { held: number; wait: Promise<unknown> }
        __openGate: () => void
      }
      await theme(mode)
      await browserContext.loginAs(evaluator.user)
      const page = await visit(`/resources/suppliers/${supplierId}`)
      assert.equal(
        await page.evaluate<boolean>('document.documentElement.classList.contains("dark")'),
        mode === 'dark'
      )
      const section = page.getByRole('region', { name: 'التقييمات', exact: true })
      await section.waitFor()
      await page.waitForFunction(() => (globalThis as unknown as Probe).__deferred.settled >= 2)
      const before = await page.evaluate(() => (globalThis as unknown as Probe).history.length)
      await section.locator('tbody tr').first().getByRole('link').click()
      await page.waitForURL(/\/resources\/supplier_evaluations\/\d+$/)
      await page.assertVisible(page.getByText(notes.at(-1)!, { exact: true }))
      await page.waitForFunction(() => (globalThis as unknown as Probe).__deferred.held === 2)

      // The answers arrive while the evaluation is still the page; Inertia handles them one
      // at a time, so the first one's page component waits at the gate and the second waits
      // behind it.
      await page.evaluate(() => {
        const probe = globalThis as unknown as Gated
        probe.__resolveGate = {
          held: 0,
          wait: new Promise<void>((open) => (probe.__openGate = open)),
        }
        probe.__deferred.release()
      })
      await page.waitForFunction(() => (globalThis as unknown as Gated).__resolveGate?.held === 1)
      // «رجوع» restores the supplier without waiting at the gate.
      await page.evaluate(() => delete (globalThis as unknown as Gated).__resolveGate)
      await page.goBack()
      await page.waitForURL(new RegExp(`/resources/suppliers/${supplierId}$`))
      await section.waitFor()
      // The held resolutions finish after the user left; their visits end.
      await page.evaluate(() => (globalThis as unknown as Gated).__openGate())
      await page.waitForFunction(() => (globalThis as unknown as Probe).__deferred.settled >= 4)
      // Let a stale page swap, if any, reach the history and the screen.
      await page.evaluate(() => new Promise((done) => setTimeout(done, 300)))

      assert.match(page.url(), new RegExp(`/resources/suppliers/${supplierId}$`))
      await page.assertVisible(section.getByRole('link', { name: 'عرض الكل', exact: true }))
      assert.equal(await page.getByText(notes.at(-1)!, { exact: true }).count(), 0)
      // No entry for the evaluation was pushed over the supplier's.
      assert.equal(
        await page.evaluate(() => (globalThis as unknown as Probe).history.length),
        before + 1
      )
    })

  test('«إضافة سجل» saves and returns to the supplier over its list', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await browserContext.loginAs(evaluator.user)
    const page = await visit(`/resources/suppliers/${supplierId}`)
    const section = page.getByRole('region', { name: 'التقييمات', exact: true })
    await section.getByRole('link', { name: 'إضافة سجل', exact: true }).click()
    await page.waitForURL(/\/resources\/supplier_evaluations\/create\?.*return=related/)
    await page
      .getByRole('combobox', { name: 'المورد', exact: true })
      .getByText(supplierName)
      .waitFor()
    const note = `تقييم مضاف ${Date.now()}`
    await page.getByLabel('ملاحظات', { exact: true }).fill(note)
    await page.getByRole('button', { name: 'حفظ السجل', exact: true }).click()
    // The supplier's dialog opens over the suppliers list, its newest evaluation first.
    await page.waitForURL(new RegExp(`/resources/suppliers/${supplierId}$`))
    const created = await db
      .from('supplier_evaluations')
      .where({ supplier_id: supplierId, notes: note })
      .first()
    assert.exists(created)
    const reopened = page
      .getByRole('dialog')
      .getByRole('region', { name: 'التقييمات', exact: true })
    await reopened.waitFor()
    assert.equal(
      await reopened.locator('tbody tr').first().getByRole('link').getAttribute('href'),
      `/resources/supplier_evaluations/${created.id}`
    )
    // The suppliers list is mounted under the dialog (hidden from the accessibility tree
    // while the modal is open).
    assert.equal(await page.locator('h1', { hasText: 'الموردون' }).count(), 1)
    // Back returns to the form's page, not to another site.
    await page.goBack()
    assert.include(page.url(), '/resources/')
  })

  for (const address of ['https://evil.example/x', '//evil.example/x', '/resources/suppliers'])
    test(`a return address in the link is ignored (${address})`, async ({
      browserContext,
      visit,
      assert,
    }) => {
      await browserContext.loginAs(evaluator.user)
      const query = new URLSearchParams({
        'defaults[supplierId]': String(supplierId),
        'return': address,
      })
      const page = await visit(`/resources/supplier_evaluations/create?${query}`)
      await page
        .getByRole('combobox', { name: 'المورد', exact: true })
        .getByText(supplierName)
        .waitFor()
      await page.getByLabel('ملاحظات', { exact: true }).fill(`عنوان مرفوض ${Date.now()}`)
      await page.getByRole('button', { name: 'حفظ السجل', exact: true }).click()
      // The usual end of a create: the evaluations list on this origin, not the address.
      await page.waitForURL(/\/resources\/supplier_evaluations$/)
      assert.notInclude(page.url(), 'evil.example')
    })
})
