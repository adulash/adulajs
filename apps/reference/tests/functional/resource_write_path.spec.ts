import { test } from '@japa/runner'
import { adula } from '#services/adula'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

const json = { Accept: 'application/json' }

// The resource write path over HTTP: partial updates (#131), deletes with dependents (#133).
test.group('Resource write path over HTTP', (group) => {
  let manager: UiActor
  group.setup(async () => {
    manager = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'مدير السجلات' })
  })

  async function customer(name: string) {
    const actor = await adula().actors.load(manager.user.id)
    return adula().resources.save('customers', actor, { name })
  }

  test('a PATCH naming one field keeps the stored required values (#131)', async ({
    client,
    assert,
  }) => {
    const created = await customer('عميل جزئي')
    const response = await client
      .patch(`/resources/customers/${created.id}`)
      .loginAs(manager.user)
      .withCsrfToken()
      .headers(json)
      .json({ email: 'partial@example.test' })
    response.assertStatus(200)
    assert.equal(response.body().data.email, 'partial@example.test')
    assert.equal(response.body().data.name, 'عميل جزئي')
  })

  test('an unknown or deleted id answers 404 before validation (#131)', async ({ client }) => {
    const created = await customer('عميل محذوف')
    const deleted = await client
      .delete(`/resources/customers/${created.id}`)
      .loginAs(manager.user)
      .withCsrfToken()
      .headers(json)
    deleted.assertStatus(200)
    for (const id of [created.id, 999999999]) {
      // A blank required value would be 422 if it were validated first.
      const response = await client
        .patch(`/resources/customers/${id}`)
        .loginAs(manager.user)
        .withCsrfToken()
        .headers(json)
        .json({ name: '   ' })
      response.assertStatus(404)
    }
  })

  test('a DELETE of a record live records reference answers 409 naming them (#133)', async ({
    client,
    assert,
  }) => {
    const actor = await adula().actors.load(manager.user.id)
    const owner = await customer('عميل له طلب')
    const order = await adula().resources.save('orders', actor, {
      customerId: owner.id,
      orgUnitId: manager.orgUnitId,
    })
    const refused = await client
      .delete(`/resources/customers/${owner.id}`)
      .loginAs(manager.user)
      .withCsrfToken()
      .headers(json)
    refused.assertStatus(409)
    assert.equal(refused.body().error.code, 'E_HAS_DEPENDENTS')
    assert.include(refused.body().error.message, 'الطلبات (1)')
    const kept = await client
      .get(`/resources/customers/${owner.id}`)
      .loginAs(manager.user)
      .headers(json)
    kept.assertStatus(200)
    // Once the order goes, the customer may go too.
    await adula().resources.transition('orders', Number(order.id), actor, 'delete', order.version)
    const removed = await client
      .delete(`/resources/customers/${owner.id}`)
      .loginAs(manager.user)
      .withCsrfToken()
      .headers(json)
    removed.assertStatus(200)
  })
})
