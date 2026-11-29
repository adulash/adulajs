import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import type { ApiClient, ApiRequest } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/**
 * #130 through the HTTP API: a write that links a missing or deleted record answers 422
 * naming the field, and an unchanged link to a parent deleted later never blocks an edit.
 */
test.group('Reference checks name the field over HTTP (#130)', (group) => {
  const knex = () => db.connection().getWriteClient()
  const asJson = (request: ApiRequest) =>
    request.withCsrfToken().header('Accept', 'application/json')
  let writer: UiActor

  group.setup(async () => {
    writer = await seedActor([
      { subject: 'customers', action: 'manage' },
      { subject: 'orders', action: 'manage' },
    ])
  })

  /** A live customer of the writer's unit. */
  async function customer(api: ApiClient) {
    const created = await asJson(api.post('/resources/customers').loginAs(writer.user)).json({
      name: `عميل ${randomUUID()}`,
    })
    created.assertStatus(201)
    return Number(created.body().data.id)
  }
  const fields = (response: { body: () => { errors: { field: string }[] } }) =>
    response.body().errors.map((entry) => entry.field)

  test('(a) creating with a missing parent is 422 on the field', async ({
    client: api,
    assert,
  }) => {
    const missing = await asJson(api.post('/resources/orders').loginAs(writer.user)).json({
      orgUnitId: writer.orgUnitId,
      notes: 'طلب لعميل مفقود',
      customerId: 999999999,
    })
    missing.assertStatus(422)
    assert.deepEqual(fields(missing), ['customerId'])
    assert.equal(
      missing.body().errors[0].message,
      'السجل المرتبط غير موجود أو محذوف أو خارج صلاحياتك'
    )
    assert.notExists(await knex()('orders').where('notes', 'طلب لعميل مفقود').first())
  })

  test('(b) an edit keeps an unchanged deleted parent; changing to a deleted one is 422', async ({
    client: api,
    assert,
  }) => {
    const parent = await customer(api)
    const created = await asJson(api.post('/resources/orders').loginAs(writer.user)).json({
      orgUnitId: writer.orgUnitId,
      notes: 'قبل',
      customerId: parent,
    })
    created.assertStatus(201)
    const id = Number(created.body().data.id)
    // The parent is soft-deleted after the link was made (directly in SQL, as in the issue).
    await knex()('customers').where('id', parent).update({ deleted_at: knex().fn.now() })

    const edited = await asJson(api.patch(`/resources/orders/${id}`).loginAs(writer.user)).json({
      notes: 'بعد',
      version: created.body().data.version,
    })
    edited.assertStatus(200)
    assert.equal(edited.body().data.notes, 'بعد')
    const row = await knex()('orders').where('id', id).first()
    assert.equal(row.notes, 'بعد')
    assert.equal(Number(row.customer_id), parent)

    const other = await customer(api)
    await knex()('customers').where('id', other).update({ deleted_at: knex().fn.now() })
    const changed = await asJson(api.patch(`/resources/orders/${id}`).loginAs(writer.user)).json({
      customerId: other,
      version: edited.body().data.version,
    })
    changed.assertStatus(422)
    assert.deepEqual(fields(changed), ['customerId'])
    const after = await knex()('orders').where('id', id).first()
    assert.equal(Number(after.customer_id), parent)
  })
})
