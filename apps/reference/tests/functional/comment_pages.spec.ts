import { test } from '@japa/runner'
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

// #123 reproduction: 56 comments on a record; the collaboration state returns the latest 50
// and a cursor, and GET …/comments?before=<cursor> returns the 6 oldest.
test.group('Older comments over HTTP (#123)', (group) => {
  let owner: UiActor
  let outsider: UiActor
  let id: number
  let base: string
  let ids: number[]
  group.setup(async () => {
    owner = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'ريم الكاتبة' })
    // Same permissions, another organization: may not read the record.
    outsider = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
      fullName: 'وليد الخارجي',
    })
    await installSampleResources()
    const saved = await adula().resources.save(
      'ui_samples',
      await adula().actors.load(owner.user.id),
      { title: 'عينة نقاش طويل', orgUnitId: owner.orgUnitId }
    )
    id = Number(saved.id)
    base = `/resources/ui_samples/${id}`
    await knex()('comments').where('resource', 'ui_samples').del()
    const rows = await knex()('comments')
      .insert(
        Array.from({ length: 56 }, (_, index) => ({
          resource: 'ui_samples',
          record_id: id,
          author_id: owner.user.id,
          body: `تعليق ${index + 1}`,
        }))
      )
      .returning('id')
    ids = rows.map((row: { id: number }) => Number(row.id)).sort((a, b) => a - b)
    return async () => {
      await knex()('comments').where('resource', 'ui_samples').del()
      await removeSampleResources()
    }
  })

  test('all 56 comments are read page by page', async ({ client, assert }) => {
    const state = await client.get(`${base}/collaboration`).loginAs(owner.user).headers(json)
    state.assertStatus(200)
    assert.lengthOf(state.body().comments, 50)
    assert.isTrue(state.body().hasMoreComments)
    const cursor = state.body().commentsCursor
    assert.equal(cursor, String(ids[6]))

    const older = await client
      .get(`${base}/comments`)
      .qs({ before: cursor })
      .loginAs(owner.user)
      .headers(json)
    older.assertStatus(200)
    assert.deepEqual(
      older.body().data.map((comment: { body: string }) => comment.body),
      ['تعليق 1', 'تعليق 2', 'تعليق 3', 'تعليق 4', 'تعليق 5', 'تعليق 6']
    )
    assert.isNull(older.body().nextCursor)
    assert.deepEqual(
      [...older.body().data, ...state.body().comments].map((comment: { id: number }) => comment.id),
      ids
    )
  })

  test('limit reads smaller pages', async ({ client, assert }) => {
    const page = await client
      .get(`${base}/comments`)
      .qs({ limit: 10 })
      .loginAs(owner.user)
      .headers(json)
    page.assertStatus(200)
    assert.deepEqual(
      page.body().data.map((comment: { id: number }) => comment.id),
      ids.slice(46)
    )
    assert.equal(page.body().nextCursor, String(ids[46]))
  })

  test('a user who cannot read the record gets 404', async ({ client }) => {
    const response = await client
      .get(`${base}/comments`)
      .qs({ before: String(ids[6]) })
      .loginAs(outsider.user)
      .headers(json)
    response.assertStatus(404)
  })

  test('a malformed cursor is refused with 422 E_CURSOR', async ({ client, assert }) => {
    const response = await client
      .get(`${base}/comments`)
      .qs({ before: 'abc' })
      .loginAs(owner.user)
      .headers(json)
    response.assertStatus(422)
    assert.equal(response.body().error.code, 'E_CURSOR')
  })
})
