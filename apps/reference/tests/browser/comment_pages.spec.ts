import { test } from '@japa/runner'
import { join } from 'node:path'
import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import {
  installSampleResources,
  removeSampleResources,
  screenshotDir,
  seedActor,
  type UiActor,
} from '#tests/helpers/ui_fixtures'

const knex = () => db.connection().getWriteClient()

// #123: the comment thread shows the latest 50 comments and «تحميل الأقدم» reads the rest.
test.group('Older comments in the browser (#123)', (group) => {
  let owner: UiActor
  let id: number
  /** Replaces the record's comments with «تعليق رقم 1» … «تعليق رقم 56». */
  const seedComments = async () => {
    await knex()('comments').where('resource', 'ui_samples').del()
    await knex()('comments').insert(
      Array.from({ length: 56 }, (_, index) => ({
        resource: 'ui_samples',
        record_id: id,
        author_id: owner.user.id,
        body: `تعليق رقم ${index + 1}`,
      }))
    )
  }
  group.setup(async () => {
    owner = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'هند القارئة' })
    await installSampleResources()
    const saved = await adula().resources.save(
      'ui_samples',
      await adula().actors.load(owner.user.id),
      { title: 'عينة التعليقات الأقدم', orgUnitId: owner.orgUnitId }
    )
    id = Number(saved.id)
    await knex()('comments').where('resource', 'ui_samples').del()
    await seedComments()
    return async () => {
      await knex()('comments').where('resource', 'ui_samples').del()
      await knex()('followers').where('resource', 'ui_samples').del()
      await removeSampleResources()
    }
  })

  test('«تحميل الأقدم» loads the 6 oldest comments', async ({ browserContext, visit, assert }) => {
    await browserContext.loginAs(owner.user)
    const page = await visit(`/resources/ui_samples/${id}`)
    const panel = page.getByRole('region', { name: 'التعاون حول السجل' })
    const thread = panel.locator('ol > li')
    // Comment text is read from the thread only: the composer can still hold a posted text.
    await thread.getByText('تعليق رقم 56', { exact: true }).waitFor()
    assert.equal(await thread.count(), 50)
    assert.equal(await thread.getByText('تعليق رقم 6', { exact: true }).count(), 0)
    assert.equal(await panel.getByText('(50+)').count(), 0)

    const older = panel.getByRole('button', { name: 'تحميل الأقدم' })
    await older.click()
    await thread.getByText('تعليق رقم 1', { exact: true }).waitFor()
    assert.equal(await thread.count(), 56)
    // Oldest first: the six older comments open the thread, before the 50 already shown.
    assert.equal(await thread.first().getByText('تعليق رقم 1', { exact: true }).count(), 1)
    assert.equal(await thread.nth(5).getByText('تعليق رقم 6', { exact: true }).count(), 1)
    assert.equal(await thread.nth(6).getByText('تعليق رقم 7', { exact: true }).count(), 1)
    // Nothing older remains: the button is gone.
    assert.equal(await older.count(), 0)
    await panel.getByRole('tab', { name: 'التعليقات (56)' }).waitFor()
    await page.screenshot({ path: join(await screenshotDir(), 'comment-pages.png') })

    // A new comment moves the latest page; the older comments stay, with none twice.
    await panel.getByLabel('تعليق جديد').fill('تعليق رقم 57')
    await panel.getByRole('button', { name: 'إضافة تعليق' }).click()
    await thread.getByText('تعليق رقم 57', { exact: true }).waitFor()
    await panel.getByRole('tab', { name: 'التعليقات (57)' }).waitFor()
    assert.equal(await thread.count(), 57)
    assert.equal(await thread.first().getByText('تعليق رقم 1', { exact: true }).count(), 1)
    assert.equal(await older.count(), 0)
  })

  test('an older page and an action never run together', async ({
    browserContext,
    visit,
    assert,
  }) => {
    await seedComments()
    await browserContext.loginAs(owner.user)
    const page = await visit(`/resources/ui_samples/${id}`)
    const panel = page.getByRole('region', { name: 'التعاون حول السجل' })
    const thread = panel.locator('ol > li')
    // Comment text is read from the thread only: the composer can still hold a posted text.
    const older = panel.getByRole('button', { name: /تحميل الأقدم|جارٍ التحميل/ })
    const submit = panel.getByRole('button', { name: 'إضافة تعليق' })
    await thread.getByText('تعليق رقم 56', { exact: true }).waitFor()

    // While a comment is being saved, no older page can be requested.
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const posting = (url: URL) => url.pathname === `/resources/ui_samples/${id}/comments`
    await page.route(posting, async (route) => {
      if (route.request().method() === 'POST') await held
      await route.continue()
    })
    await panel.getByLabel('تعليق جديد').fill('تعليق رقم 57')
    await submit.click()
    try {
      await panel
        .locator('button:disabled', { hasText: 'تحميل الأقدم' })
        .waitFor({ timeout: 10000 })
      assert.isTrue(await older.isDisabled())
    } finally {
      release()
    }
    await thread.getByText('تعليق رقم 57', { exact: true }).waitFor()
    await page.unroute(posting)

    // While an older page is being read, no comment can be posted.
    let releaseOlder = () => {}
    const heldOlder = new Promise<void>((resolve) => (releaseOlder = resolve))
    const reading = (url: URL) => posting(url) && url.searchParams.has('before')
    await page.route(reading, async (route) => {
      await heldOlder
      await route.continue()
    })
    await panel.getByLabel('تعليق جديد').fill('تعليق رقم 58')
    try {
      await older.click()
      await panel.getByRole('button', { name: 'جارٍ التحميل…' }).waitFor({ timeout: 10000 })
      assert.isTrue(await submit.isDisabled())
    } finally {
      releaseOlder()
    }
    await thread.getByText('تعليق رقم 1', { exact: true }).waitFor()
    // 57 comments, each once, oldest first, and nothing older left.
    assert.equal(await thread.count(), 57)
    assert.equal(await thread.first().getByText('تعليق رقم 1', { exact: true }).count(), 1)
    assert.equal(await thread.nth(7).getByText('تعليق رقم 8', { exact: true }).count(), 1)
    assert.equal(await panel.getByRole('button', { name: 'تحميل الأقدم' }).count(), 0)
  })
})
