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

// #126 reproduction: A unfollows a record, then comments on it; `…/collaboration` read as A
// keeps `following: false`, and a follower at `mentions` hears only their mentions.
test.group('Follow levels over HTTP (#126)', (group) => {
  let author: UiActor
  let colleague: UiActor
  let id: number
  let base: string
  group.setup(async () => {
    author = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'أمل الكاتبة' })
    colleague = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
      orgUnitId: author.orgUnitId,
      fullName: 'رائد الزميل',
      level: 0,
    })
    await installSampleResources()
    const saved = await adula().resources.save(
      'ui_samples',
      await adula().actors.load(author.user.id),
      { title: 'عينة مستويات المتابعة', orgUnitId: author.orgUnitId }
    )
    id = Number(saved.id)
    base = `/resources/ui_samples/${id}`
    return () => removeSampleResources()
  })
  group.each.setup(async () => {
    await knex()('comments').where('resource', 'ui_samples').del()
    await knex()('followers').where('resource', 'ui_samples').del()
    await knex()('notifications').whereIn('user_id', [author.user.id, colleague.user.id]).del()
  })

  async function follow(client: ApiClient, user: UiActor, payload: Record<string, unknown>) {
    const response = await client
      .put(`${base}/follow`)
      .loginAs(user.user)
      .withCsrfToken()
      .headers(json)
      .json(payload)
    return response
  }
  async function comment(client: ApiClient, user: UiActor, payload: Record<string, unknown>) {
    const response = await client
      .post(`${base}/comments`)
      .loginAs(user.user)
      .withCsrfToken()
      .headers(json)
      .json(payload)
    response.assertStatus(201)
  }
  async function state(client: ApiClient, user: UiActor) {
    const response = await client.get(`${base}/collaboration`).loginAs(user.user).headers(json)
    response.assertStatus(200)
    return response.body()
  }
  async function inbox(client: ApiClient, user: UiActor) {
    const response = await client.get('/notifications').loginAs(user.user).headers(json)
    response.assertStatus(200)
    return (response.body().data as { title: string }[]).map((row) => row.title)
  }

  test('an explicit unfollow survives the author’s own comment', async ({ client, assert }) => {
    const response1 = await follow(client, author, { following: true })
    response1.assertStatus(200)
    const response2 = await follow(client, author, { following: false })
    response2.assertStatus(200)
    await comment(client, author, { body: 'ملاحظة بعد إلغاء المتابعة' })
    const after = await state(client, author)
    assert.isFalse(after.following)
    assert.equal(after.followLevel, 'none')
    assert.equal(after.followers, 0)
  })

  test('follow: false keeps the author out; follow: true follows again', async ({
    client,
    assert,
  }) => {
    await comment(client, author, { body: 'بلا متابعة', follow: false })
    let current = await state(client, author)
    assert.isFalse(current.following)
    assert.isNull(current.followLevel)
    await comment(client, author, { body: 'تابع الآن', follow: true })
    current = await state(client, author)
    assert.isTrue(current.following)
    assert.equal(current.followLevel, 'all')
    assert.equal(current.followers, 1)
  })

  test('a mentions follower hears mentions only; unknown levels are refused', async ({
    client,
    assert,
  }) => {
    const response3 = await follow(client, colleague, { level: 'mentions' })
    response3.assertStatus(200)
    const refused = await follow(client, colleague, { level: 'loud' })
    refused.assertStatus(422)
    assert.equal(refused.body().error.code, 'E_FOLLOW')
    const shown = await state(client, colleague)
    assert.isTrue(shown.following)
    assert.equal(shown.followLevel, 'mentions')

    await comment(client, author, { body: 'تعليق عام' })
    assert.deepEqual(await inbox(client, colleague), [])
    await comment(client, author, { body: 'راجع هذا', mentions: [colleague.user.id] })
    assert.deepEqual(await inbox(client, colleague), ['أشار إليك أمل الكاتبة'])

    // Back to all activity: the next comment reaches the colleague as a follower.
    const response4 = await follow(client, colleague, { level: 'all' })
    response4.assertStatus(200)
    await comment(client, author, { body: 'تعليق ثانٍ' })
    assert.lengthOf(await inbox(client, colleague), 2)
  })
})
