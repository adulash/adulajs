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

// #125 reproduction: post a comment without mentions, edit it to mention a colleague; the
// comment lists the mention and the colleague receives `comment.mentioned` once.
test.group('Editing a comment changes its mentions over HTTP (#125)', (group) => {
  let owner: UiActor
  let colleague: UiActor
  let outsider: UiActor
  let id: number
  let base: string
  group.setup(async () => {
    owner = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'هالة الكاتبة' })
    colleague = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
      orgUnitId: owner.orgUnitId,
      fullName: 'سامي الزميل',
      level: 0,
    })
    // Same permissions, another organization: may not read the record.
    outsider = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
      fullName: 'جود الخارجية',
    })
    await installSampleResources()
    const saved = await adula().resources.save(
      'ui_samples',
      await adula().actors.load(owner.user.id),
      { title: 'عينة تعديل الإشارات', orgUnitId: owner.orgUnitId }
    )
    id = Number(saved.id)
    base = `/resources/ui_samples/${id}`
    return () => removeSampleResources()
  })
  group.each.setup(async () => {
    await knex()('comments').where('resource', 'ui_samples').del()
    await knex()('followers').where('resource', 'ui_samples').del()
    await knex()('notifications').whereIn('user_id', [colleague.user.id, outsider.user.id]).del()
  })

  async function post(body: string, client: ApiClient) {
    const created = await client
      .post(`${base}/comments`)
      .loginAs(owner.user)
      .withCsrfToken()
      .headers(json)
      .json({ body })
    created.assertStatus(201)
    return Number(created.body().data.id)
  }
  /** Edits the comment as its author and checks the response status. */
  async function edit(
    client: ApiClient,
    comment: number,
    payload: Record<string, unknown>,
    status = 200
  ) {
    const response = await client
      .patch(`${base}/comments/${comment}`)
      .loginAs(owner.user)
      .withCsrfToken()
      .headers(json)
      .json(payload)
    response.assertStatus(status)
    return response
  }
  async function mentionedInbox(client: ApiClient) {
    const inbox = await client.get('/notifications').loginAs(colleague.user).headers(json)
    inbox.assertStatus(200)
    return (inbox.body().data as { title: string; body: string }[]).filter((row) =>
      row.title.startsWith('أشار إليك')
    )
  }
  async function shownMentions(client: ApiClient, comment: number) {
    const state = await client.get(`${base}/collaboration`).loginAs(owner.user).headers(json)
    state.assertStatus(200)
    return state.body().comments.find((entry: { id: number }) => entry.id === comment).mentions
  }

  test('an edit that adds a mention lists it and notifies the colleague once', async ({
    client,
    assert,
  }) => {
    const comment = await post('مسودة أولى', client)
    await edit(client, comment, {
      body: 'يرجى مراجعة البند الثالث',
      mentions: [colleague.user.id],
    })
    assert.deepEqual(await shownMentions(client, comment), [
      { id: colleague.user.id, name: 'سامي الزميل' },
    ])
    const inbox = await mentionedInbox(client)
    assert.deepEqual(
      inbox.map((row) => [row.title, row.body]),
      [
        [
          'أشار إليك هالة الكاتبة',
          'في عينات الواجهة «عينة تعديل الإشارات»: يرجى مراجعة البند الثالث',
        ],
      ]
    )

    // A second edit, with the same list or none, notifies nobody again.
    await edit(client, comment, { body: 'تصحيح', mentions: [colleague.user.id] })
    await edit(client, comment, { body: 'تصحيح ثانٍ' })
    assert.lengthOf(await mentionedInbox(client), 1)
    assert.lengthOf(await shownMentions(client, comment), 1)

    // An empty list removes the mention.
    await edit(client, comment, { body: 'بلا إشارة', mentions: [] })
    assert.deepEqual(await shownMentions(client, comment), [])
  })

  test('an edit that mentions a user outside the record scope is refused', async ({
    client,
    assert,
  }) => {
    const comment = await post('مسودة', client)
    const refused = await edit(
      client,
      comment,
      { body: 'تسريب؟', mentions: [outsider.user.id] },
      422
    )
    assert.equal(refused.body().error.code, 'E_MENTION')
    const row = await knex()('comments').where('id', comment).first('body')
    assert.equal(row.body, 'مسودة')
    const inbox = await client.get('/notifications').loginAs(outsider.user).headers(json)
    assert.lengthOf(inbox.body().data, 0)
  })

  test('deleting the comment withdraws the mention added on edit', async ({ client, assert }) => {
    const comment = await post('مسودة', client)
    await edit(client, comment, { body: 'نص سيُحذف', mentions: [colleague.user.id] })
    const removed = await client
      .delete(`${base}/comments/${comment}`)
      .loginAs(owner.user)
      .withCsrfToken()
      .headers(json)
    removed.assertStatus(200)
    const rows = await mentionedInbox(client)
    assert.lengthOf(rows, 1)
    assert.notInclude(rows[0].body, 'نص سيُحذف')
  })
})
