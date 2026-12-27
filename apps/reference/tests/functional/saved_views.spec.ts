import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import {
  installSampleResources,
  removeSampleResources,
  seedActor,
  type UiActor,
} from '#tests/helpers/ui_fixtures'

const json = { Accept: 'application/json' }
const knex = () => db.connection().getWriteClient()
const base = '/resources/ui_samples/views'

test.group('Saved views over HTTP', (group) => {
  let owner: UiActor
  let colleague: UiActor
  let outsider: UiActor
  group.setup(async () => {
    owner = await seedActor([{ subject: 'all', action: 'manage' }])
    colleague = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
      orgUnitId: owner.orgUnitId,
    })
    outsider = await seedActor([{ subject: 'customers', action: 'view' }], {
      orgUnitId: owner.orgUnitId,
    })
    await installSampleResources()
    return () => removeSampleResources()
  })
  group.each.setup(async () => {
    await knex()('saved_views').del()
  })

  test('a saved view is stored and listed on the generated index page', async ({
    client,
    assert,
  }) => {
    const created = await client
      .post(base)
      .loginAs(owner.user)
      .withCsrfToken()
      .headers(json)
      .json({
        name: 'العينات المفعّلة',
        query: { sort: 'quantity', direction: 'desc', filters: { enabled: 'true' } },
      })
    created.assertStatus(200)
    assert.equal(created.body().data.name, 'العينات المفعّلة')
    assert.isTrue(created.body().data.own)

    const page = await client
      .get('/resources/ui_samples')
      .loginAs(owner.user)
      .header('Accept', 'text/html')
      .withInertia()
    page.assertStatus(200)
    const views = page.body().props.view.savedViews
    assert.lengthOf(views, 1)
    assert.deepEqual(views[0].query, {
      sort: 'quantity',
      direction: 'desc',
      filters: { enabled: 'true' },
    })
  })

  test('an unsupported query key is refused before it can drive a list request', async ({
    client,
    assert,
  }) => {
    for (const query of [
      { sort: 'enabled' },
      { filters: { amount: '1' } },
      { limit: 1000 },
      { direction: 'asc' },
    ]) {
      const response = await client
        .post(base)
        .loginAs(owner.user)
        .withCsrfToken()
        .headers(json)
        .json({ name: 'مرفوض', query })
      response.assertStatus(422)
      assert.equal(response.body().error.code, 'E_VIEW_QUERY')
    }
    const rows = await knex()('saved_views').count('* as count')
    assert.equal(rows[0].count, '0')
  })

  test('shared views reach colleagues while private ones stay hidden', async ({
    client,
    assert,
  }) => {
    await client
      .post(base)
      .loginAs(owner.user)
      .withCsrfToken()
      .headers(json)
      .json({ name: 'مشترك', query: { sort: 'quantity' }, shared: true })
    await client
      .post(base)
      .loginAs(owner.user)
      .withCsrfToken()
      .headers(json)
      .json({ name: 'خاص', query: {} })
    const page = await client
      .get('/resources/ui_samples')
      .loginAs(colleague.user)
      .header('Accept', 'text/html')
      .withInertia()
    const views = page.body().props.view.savedViews
    assert.deepEqual(
      views.map((view: { name: string; own: boolean }) => [view.name, view.own]),
      [['مشترك', false]]
    )
  })

  test('a read-only colleague cannot publish a shared view', async ({ client, assert }) => {
    const refused = await client
      .post(base)
      .loginAs(colleague.user)
      .withCsrfToken()
      .headers(json)
      .json({ name: 'للجميع', query: {}, shared: true })
    refused.assertStatus(403)
    const rows = await knex()('saved_views').count('* as count')
    assert.equal(rows[0].count, '0')
  })

  test('a colleague cannot delete a view they do not own', async ({ client, assert }) => {
    const created = await client
      .post(base)
      .loginAs(owner.user)
      .withCsrfToken()
      .headers(json)
      .json({ name: 'للحذف', query: {}, shared: true })
    const id = created.body().data.id
    const denied = await client
      .delete(`${base}/${id}`)
      .loginAs(colleague.user)
      .withCsrfToken()
      .headers(json)
    denied.assertStatus(404)
    const removed = await client
      .delete(`${base}/${id}`)
      .loginAs(owner.user)
      .withCsrfToken()
      .headers(json)
    removed.assertStatus(200)
    const rows = await knex()('saved_views').count('* as count')
    assert.equal(rows[0].count, '0')
  })

  test('an actor without view permission on the resource is refused', async ({
    client,
    assert,
  }) => {
    const response = await client
      .post(base)
      .loginAs(outsider.user)
      .withCsrfToken()
      .headers(json)
      .json({ name: 'ممنوع', query: {} })
    response.assertStatus(403)
    assert.equal(response.body().error.code, 'E_FORBIDDEN')
  })

  test('anonymous clients cannot save a view', async ({ client }) => {
    const response = await client.post(base).withCsrfToken().headers(json).json({
      name: 'مجهول',
      query: {},
    })
    response.assertStatus(401)
  })
})

/** #147: a shared view appears only to its audience, and only `share` may publish one. */
test.group('Saved view audiences over HTTP', (group) => {
  const editorRules = ['view', 'update', 'share'].map((action) => ({
    subject: 'ui_samples',
    action,
  }))
  let first: UiActor
  let second: UiActor
  let reader: UiActor
  group.setup(async () => {
    first = await seedActor(editorRules)
    second = await seedActor(editorRules)
    reader = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
      orgUnitId: first.orgUnitId,
    })
    await installSampleResources()
    return () => removeSampleResources()
  })
  group.each.setup(async () => {
    await knex()('saved_views').del()
  })

  const save = (client: ApiClient, actor: UiActor, body: Record<string, unknown>) =>
    client.post(base).loginAs(actor.user).withCsrfToken().headers(json).json(body)
  const listed = async (client: ApiClient, actor: UiActor) => {
    const page = await client
      .get('/resources/ui_samples')
      .loginAs(actor.user)
      .header('Accept', 'text/html')
      .withInertia()
    page.assertStatus(200)
    return (page.body().props.view.savedViews as { name: string; own: boolean }[]).map((view) => [
      view.name,
      view.own,
    ])
  }

  test('a view shared with one role reaches that role only, and an open one reaches all', async ({
    client,
    assert,
  }) => {
    const narrowed = await save(client, first, {
      name: 'للدور الأول',
      query: {},
      shared: true,
      audience: { roles: [first.roleId] },
    })
    narrowed.assertStatus(200)
    assert.deepEqual(narrowed.body().data.audience, { roles: [first.roleId], units: null })
    const open = await save(client, first, { name: 'للجميع', query: {}, shared: true })
    open.assertStatus(200)

    assert.deepEqual(await listed(client, first), [
      ['للجميع', true],
      ['للدور الأول', true],
    ])
    assert.deepEqual(await listed(client, second), [['للجميع', false]])
    assert.deepEqual(await listed(client, reader), [['للجميع', false]])
  })

  test('re-saving a shared view without an audience keeps its audience', async ({
    client,
    assert,
  }) => {
    await save(client, first, {
      name: 'للدور الأول',
      query: {},
      shared: true,
      audience: { roles: [first.roleId] },
    })
    const resaved = await save(client, first, {
      name: 'للدور الأول',
      query: { sort: 'quantity' },
      shared: true,
    })
    resaved.assertStatus(200)
    assert.deepEqual(resaved.body().data.audience, { roles: [first.roleId], units: null })
    assert.deepEqual(await listed(client, second), [])

    const cleared = await save(client, first, {
      name: 'للدور الأول',
      query: {},
      shared: true,
      audience: null,
    })
    cleared.assertStatus(200)
    assert.isNull(cleared.body().data.audience)
    assert.deepEqual(await listed(client, second), [['للدور الأول', false]])
  })

  test('a reader without share can neither publish a view nor read the audience options', async ({
    client,
    assert,
  }) => {
    const refused = await save(client, reader, {
      name: 'ممنوع',
      query: {},
      shared: true,
      audience: { roles: [reader.roleId] },
    })
    refused.assertStatus(403)
    assert.equal(refused.body().error.code, 'E_FORBIDDEN')
    const options = await client.get(`${base}/audience`).loginAs(reader.user).headers(json)
    options.assertStatus(403)
    assert.equal(options.body().error.code, 'E_FORBIDDEN')
    const rows = await knex()('saved_views').count('* as count')
    assert.equal(rows[0].count, '0')
  })

  test('the audience options list labelled roles and units within the author scope', async ({
    client,
    assert,
  }) => {
    const response = await client.get(`${base}/audience`).loginAs(first.user).headers(json)
    response.assertStatus(200)
    const { roles, units } = response.body().data as {
      roles: { id: number; name: string }[]
      units: { id: number; name: string; path: string }[]
    }
    const role = roles.find((entry) => entry.id === first.roleId)
    assert.match(role!.name, /^ui-/)
    const unit = await knex()('org_units').where('id', first.orgUnitId).first('name')
    assert.deepEqual(units, [{ id: first.orgUnitId, name: unit.name, path: unit.name }])
  })

  test('an audience outside the author scope or of the wrong shape is refused', async ({
    client,
    assert,
  }) => {
    for (const audience of [
      { units: [second.orgUnitId] },
      { roles: [2147483647] },
      { roles: ['1'] },
      { roles: [1.5] },
      { teams: [1] },
      [first.roleId],
    ]) {
      const response = await save(client, first, {
        name: 'مرفوض',
        query: {},
        shared: true,
        audience,
      })
      response.assertStatus(422)
      assert.equal(response.body().error.code, 'E_VIEW_AUDIENCE')
    }
    const rows = await knex()('saved_views').count('* as count')
    assert.equal(rows[0].count, '0')
  })
})
