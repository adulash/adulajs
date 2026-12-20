import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import {
  installSampleResources,
  removeSampleResources,
  seedActor,
  type UiActor,
} from '#tests/helpers/ui_fixtures'

const json = { Accept: 'application/json' }
const knex = () => db.connection().getWriteClient()

/** Issue #121: tags typed with harakat, in another case or another hamza form are one tag. */
test.group('Record tags compare on a normalized key over HTTP', (group) => {
  let editor: UiActor
  let first: number
  let second: number
  group.setup(async () => {
    editor = await seedActor([{ subject: 'ui_samples', action: 'manage' }], {
      fullName: 'منار المحررة',
    })
    await installSampleResources()
    const actor = await adula().actors.load(editor.user.id)
    const save = async (title: string) => {
      const saved = await adula().resources.save('ui_samples', actor, {
        title,
        amount: 10,
        orgUnitId: editor.orgUnitId,
      })
      return Number(saved.id)
    }
    first = await save('سجل الوسم الأول')
    second = await save('سجل الوسم الثاني')
    return () => removeSampleResources()
  })
  group.each.setup(async () => {
    await knex()('taggables')
      .where('resource', 'ui_samples')
      .whereIn('record_id', [first, second])
      .del()
    // Tags left by an earlier run would keep their spelling; each test starts without them.
    await knex()('tags').whereIn('key', ['مراجعة', 'case a', 'ادارة']).del()
  })

  const put = (client: ApiClient, id: number, tags: string[]) =>
    client
      .put(`/resources/ui_samples/${id}/tags`)
      .loginAs(editor.user)
      .withCsrfToken()
      .headers(json)
      .json({ tags })

  test('a tag with harakat is saved without them', async ({ client, assert }) => {
    const response = await put(client, first, ['مُرَاجَعَة'])
    response.assertStatus(200)
    assert.deepEqual(response.body().data, ['مراجعة'])
  })

  test('case variants are one tag shown in the first spelling', async ({ client, assert }) => {
    const response = await put(client, first, ['Case A', 'case a'])
    response.assertStatus(200)
    assert.deepEqual(response.body().data, ['Case A'])
  })

  test('hamza variants on two records are the same tag', async ({ client, assert }) => {
    const firstSave = await put(client, first, ['إدارة'])
    firstSave.assertStatus(200)
    const other = await put(client, second, ['ادارة'])
    other.assertStatus(200)
    assert.deepEqual(other.body().data, ['إدارة'])
    const ids = await knex()('taggables')
      .where('resource', 'ui_samples')
      .whereIn('record_id', [first, second])
      .pluck('tag_id')
    assert.lengthOf(ids, 2)
    assert.equal(ids[0], ids[1])
    const list = await client
      .get('/resources/ui_samples')
      .qs({ tag: 'ادارة' })
      .loginAs(editor.user)
      .headers(json)
    list.assertStatus(200)
    assert.sameMembers(
      list.body().data.map((row: { id: number }) => Number(row.id)),
      [first, second]
    )
    const options = await client
      .get('/resources/ui_samples/tag-options')
      .loginAs(editor.user)
      .headers(json)
    options.assertStatus(200)
    assert.include(options.body().data, 'إدارة')
    assert.notInclude(options.body().data, 'ادارة')
  })
})
