import { test } from '@japa/runner'
import type { ApiRequest } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/**
 * Related records (ADR 060) over HTTP on the suppliers fixture: a supplier's dialog lists its
 * newest evaluations through the evaluator's own list, «عرض الكل» opens that list filtered to
 * the supplier, and a supplier the actor cannot see answers exactly as one that does not exist.
 */
test.group('Related records over HTTP (ADR 060)', (group) => {
  const html = { Accept: 'text/html' }
  const asJson = (request: ApiRequest) => request.header('Accept', 'application/json')
  let evaluator: UiActor
  let outsider: UiActor
  let supplierId: number
  let otherSupplierId: number
  let hiddenSupplierId: number
  let ids: number[]

  const supplier = (code: string, orgUnitId: number, actorId: number) =>
    adula()
      .resources.systemSave(
        'suppliers',
        { code, name: `مورد ${code}`, commercialRegister: '1010654321', orgUnitId },
        undefined,
        { actorId }
      )
      .then((saved) => Number(saved.id))
  const evaluation = (linked: number, notes: string, actorId: number) =>
    adula()
      .resources.systemSave(
        'supplier_evaluations',
        { supplierId: linked, evaluatedOn: new Date().toISOString().slice(0, 10), notes },
        undefined,
        { actorId }
      )
      .then((saved) => Number(saved.id))

  group.setup(async () => {
    evaluator = await seedActor([
      { subject: 'supplier_evaluations', action: 'manage' },
      { subject: 'suppliers', action: 'view' },
    ])
    // Views suppliers only: no evaluations section, and no evaluations through the filter.
    outsider = await seedActor([{ subject: 'suppliers', action: 'view' }], {
      orgUnitId: evaluator.orgUnitId,
    })
    // Another unit's supplier, outside the evaluator's scope.
    const elsewhere = await seedActor([{ subject: 'suppliers', action: 'view' }])
    supplierId = await supplier('SUP-0601', evaluator.orgUnitId, evaluator.user.id)
    otherSupplierId = await supplier('SUP-0602', evaluator.orgUnitId, evaluator.user.id)
    hiddenSupplierId = await supplier('SUP-0603', elsewhere.orgUnitId, elsewhere.user.id)
    ids = []
    for (let index = 1; index <= 12; index++)
      ids.push(await evaluation(supplierId, `تقييم ${index}`, evaluator.user.id))
    await evaluation(otherSupplierId, 'مورد آخر', evaluator.user.id)
    await evaluation(hiddenSupplierId, 'وحدة أخرى', elsewhere.user.id)
  })

  group.teardown(async () => {
    const suppliers = [supplierId, otherSupplierId, hiddenSupplierId]
    await db.from('supplier_evaluations').whereIn('supplier_id', suppliers).delete()
    await db.from('suppliers').whereIn('id', suppliers).delete()
  })

  test('the record page defers its newest related records with their description', async ({
    client,
    assert,
  }) => {
    const initial = await client
      .get(`/resources/suppliers/${supplierId}`)
      .loginAs(evaluator.user)
      .headers(html)
      .withInertia()
    initial.assertStatus(200)
    const description = initial.body().props.view.relatedResources.supplier_evaluations
    assert.equal(description.name, 'supplier_evaluations')
    assert.notProperty(initial.body().props, 'relatedData')
    const deferred = await client
      .get(`/resources/suppliers/${supplierId}`)
      .loginAs(evaluator.user)
      .headers(html)
      .withInertiaPartialReload('resources/page', ['relatedData'])
    deferred.assertStatus(200)
    const [section] = deferred.body().props.relatedData
    assert.equal(section.key, 'supplier_evaluations.supplierId')
    assert.equal(section.label.ar, 'التقييمات')
    assert.lengthOf(section.rows, 10)
    assert.isTrue(section.hasMore)
    assert.isTrue(section.canCreate)
    assert.deepEqual(
      section.rows.map((row: { id: number }) => row.id),
      [...ids].reverse().slice(0, 10)
    )
    assert.isTrue(
      section.rows.every((row: { supplierId: number }) => row.supplierId === supplierId)
    )
  })

  test('the record dialog endpoint carries the same sections', async ({ client, assert }) => {
    const shown = await asJson(
      client.get(`/resources/suppliers/${supplierId}/view`).loginAs(evaluator.user)
    )
    shown.assertStatus(200)
    assert.equal(
      shown.body().view.relatedResources.supplier_evaluations.name,
      'supplier_evaluations'
    )
    assert.lengthOf(shown.body().relatedData[0].rows, 10)
  })

  test('«عرض الكل» lists only the record’s related rows', async ({ client, assert }) => {
    const list = await asJson(
      client
        .get('/resources/supplier_evaluations')
        .qs({ related: { supplierId: String(supplierId) }, limit: 50 })
        .loginAs(evaluator.user)
    )
    list.assertStatus(200)
    assert.sameMembers(
      list.body().data.map((row: { id: number }) => row.id),
      ids
    )
  })

  test('a hidden supplier and a missing one answer identically', async ({ client, assert }) => {
    const ask = (id: number | string) =>
      asJson(
        client
          .get('/resources/supplier_evaluations')
          .qs({ related: { supplierId: String(id) } })
          .loginAs(evaluator.user)
      )
    const hidden = await ask(hiddenSupplierId)
    const missing = await ask(999_999_999)
    const malformed = await ask('1 or 1=1')
    hidden.assertStatus(404)
    missing.assertStatus(404)
    malformed.assertStatus(404)
    assert.deepEqual(hidden.body(), missing.body())
    assert.deepEqual(malformed.body(), missing.body())
    // A field without `related` is not a related filter.
    const unsupported = await asJson(
      client
        .get('/resources/supplier_evaluations')
        .qs({ related: { notes: String(supplierId) } })
        .loginAs(evaluator.user)
    )
    unsupported.assertStatus(422)
  })

  test('without the related resource there is no section and no filtered list', async ({
    client,
    assert,
  }) => {
    const initial = await client
      .get(`/resources/suppliers/${supplierId}`)
      .loginAs(outsider.user)
      .headers(html)
      .withInertia()
    initial.assertStatus(200)
    assert.deepEqual(initial.body().props.view.relatedResources, {})
    const deferred = await client
      .get(`/resources/suppliers/${supplierId}`)
      .loginAs(outsider.user)
      .headers(html)
      .withInertiaPartialReload('resources/page', ['relatedData'])
    assert.deepEqual(deferred.body().props.relatedData, [])
    const list = await asJson(
      client
        .get('/resources/supplier_evaluations')
        .qs({ related: { supplierId: String(supplierId) } })
        .loginAs(outsider.user)
    )
    list.assertStatus(403)
  })
})
