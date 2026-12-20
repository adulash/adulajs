import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import { seedActor } from '#tests/helpers/ui_fixtures'

/**
 * Row actions and the restore confirmation name a record by its title, the way users know
 * it, instead of «السجل <id>» (#120). Runs on the test-only tasks fixture (ADR 017).
 */
const knex = () => db.connection().getWriteClient()

test.group('Record titles in list actions and the trash', () => {
  test('the restore dialog and row actions name the record by its title (#120)', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const stamp = randomUUID().slice(0, 8)
    const owner = await seedActor([{ subject: 'all', action: 'manage' }], {
      fullName: 'مستعيد بالعنوان',
    })
    const runtime = adula()
    const actor = await runtime.actors.load(owner.user.id)
    const title = `عقد التوريد ${stamp}`
    const saved = await runtime.resources.save('tasks', actor, {
      title,
      done: false,
      orgUnitId: owner.orgUnitId,
    })
    const id = Number(saved.id)
    await browserContext.loginAs(owner.user)

    // Active list: view, edit and select name the row by its title.
    const page = await visit(`/resources/tasks?search=${stamp}`)
    await page.getByRole('link', { name: `عرض «${title}»`, exact: true }).waitFor()
    await page.assertVisible(page.getByRole('link', { name: `تعديل «${title}»`, exact: true }))
    await page.assertVisible(page.getByRole('checkbox', { name: `تحديد «${title}»`, exact: true }))
    assert.equal(await page.getByRole('link', { name: `عرض السجل ${id}` }).count(), 0)

    // A second record without a title keeps the «السجل <id>» fallback. The owner's unit
    // holds only these two, so the unsearched trash lists exactly them.
    const blank = await runtime.resources.save('tasks', actor, {
      title: `بلا عنوان ${stamp}`,
      done: false,
      orgUnitId: owner.orgUnitId,
    })
    const blankId = Number(blank.id)
    await knex()('tasks').where('id', blankId).update({ title: '' })
    await knex()('tasks').whereIn('id', [id, blankId]).update({ deleted_at: new Date() })
    await page.goto('/resources/tasks/trash')
    await page.assertElementsCount('tbody tr[aria-rowindex]', 2)
    await page.getByRole('button', { name: `استعادة السجل ${blankId}`, exact: true }).click()
    const fallback = page.getByRole('dialog', { name: 'استعادة السجل' })
    await page.assertVisible(
      fallback.getByText(`سيعود السجل ${blankId} إلى السجلات النشطة ويظهر في القوائم.`, {
        exact: true,
      })
    )
    await fallback.getByRole('button', { name: 'تراجع', exact: true }).click()
    await fallback.waitFor({ state: 'hidden' })

    const restore = page.getByRole('button', { name: `استعادة «${title}»`, exact: true })
    await restore.click()
    const dialog = page.getByRole('dialog', { name: 'استعادة السجل' })
    await dialog.waitFor()
    await page.assertVisible(
      dialog.getByText(`سيعود «${title}» إلى السجلات النشطة ويظهر في القوائم.`, { exact: true })
    )
    await dialog.getByRole('button', { name: 'استعادة', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    const restored = await knex()('tasks').where('id', id).first()
    assert.isNull(restored.deleted_at)
  })
})
