import { test } from '@japa/runner'
import type { ApiRequest } from '@japa/api-client'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import { consumeEvent, type DomainEvent } from 'adula'
import { listeners } from '#start/listeners'
import { adula } from '#services/adula'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

const knex = () => db.connection().getWriteClient()

/** Delivers pending outbox events to every registered listener, as the worker does. */
async function drainOutbox() {
  const rows = await knex()('outbox').whereNull('published_at').orderBy('created_at')
  for (const row of rows) {
    const event: DomainEvent = { id: row.id, event: row.event, payload: row.payload }
    for (const listener of listeners) await consumeEvent(knex(), listener, event)
    await knex()('outbox').where('id', row.id).update({ published_at: knex().fn.now() })
  }
}

const unitOf = async (id: unknown) => {
  const row = await knex()('supplier_visits').where('id', Number(id)).first('org_unit_id')
  return Number(row.org_unit_id)
}

/**
 * #132 through HTTP, on the supplier visits fixture: a visit lives in its supplier's unit,
 * else its supply category's, else the organization root. The client never sends the unit,
 * and moving the supplier (or the category that decides) moves the visit.
 */
test.group('Scope from the narrowest optional parent over HTTP (#132)', (group) => {
  const asJson = (request: ApiRequest) =>
    request.withCsrfToken().header('Accept', 'application/json')
  let manager: UiActor
  let rootId: number
  let northId: number
  let southId: number
  let supplierId: number
  let categoryId: number

  group.setup(async () => {
    const tag = randomUUID().replaceAll('-', '_').slice(0, 12)
    const [root] = await knex()('org_units')
      .insert({ name: 'المنظمة', type: 'root', path: `spv_${tag}` })
      .returning('id')
    rootId = Number(root.id)
    const child = async (name: string, key: string) => {
      const [unit] = await knex()('org_units')
        .insert({ name, type: 'branch', parent_id: rootId, path: `spv_${tag}.${key}` })
        .returning('id')
      return Number(unit.id)
    }
    northId = await child('فرع الشمال', 'n')
    southId = await child('فرع الجنوب', 's')
    manager = await seedActor(
      [
        { subject: 'suppliers', action: 'manage' },
        { subject: 'supply_categories', action: 'manage' },
        { subject: 'supplier_visits', action: 'manage' },
      ],
      { fullName: 'مدير الزيارات', orgUnitId: rootId }
    )
    const supplier = await adula().resources.systemSave(
      'suppliers',
      {
        code: 'SUP-0132',
        name: 'مورد الزيارات',
        commercialRegister: '1010132132',
        orgUnitId: northId,
      },
      undefined,
      { actorId: manager.user.id }
    )
    supplierId = Number(supplier.id)
    const category = await adula().resources.systemSave(
      'supply_categories',
      { name: `فئة الزيارات ${tag}`, orgUnitId: southId },
      undefined,
      { actorId: manager.user.id }
    )
    categoryId = Number(category.id)
  })

  test('a create without orgUnitId lands in the supplier unit, then the category unit', async ({
    client,
    assert,
  }) => {
    const withSupplier = await asJson(
      client.post('/resources/supplier_visits').loginAs(manager.user)
    ).json({ supplierId, categoryId, purpose: 'مراجعة العقد' })
    withSupplier.assertStatus(201)
    assert.equal(withSupplier.body().data.orgUnitId, northId)
    assert.equal(await unitOf(withSupplier.body().data.id), northId)

    const withCategory = await asJson(
      client.post('/resources/supplier_visits').loginAs(manager.user)
    ).json({ categoryId, purpose: 'تقييم الفئة' })
    withCategory.assertStatus(201)
    assert.equal(await unitOf(withCategory.body().data.id), southId)
  })

  test('with neither parent: several roots are refused, a single root receives it', async ({
    client,
    assert,
  }) => {
    // A second top-level unit: the root is ambiguous, so the record needs a parent. The
    // shared test database also holds the top-level units other suites seed.
    await knex()('org_units').insert({
      name: 'منظمة أخرى',
      type: 'root',
      path: `spv_other_${randomUUID().replaceAll('-', '_').slice(0, 12)}`,
    })
    const others = await knex()('org_units')
      .whereNull('parent_id')
      .whereNot('id', rootId)
      .pluck('id')
    const refused = await asJson(
      client.post('/resources/supplier_visits').loginAs(manager.user)
    ).json({ purpose: 'زيارة عامة' })
    refused.assertStatus(422)
    assert.equal(refused.body().error.code, 'E_SCOPE_ROOT')
    // A single-root organization: the other top-level units hang under this root for the
    // duration of the request only (their paths, and so every actor's scope, are untouched).
    await knex()('org_units').whereIn('id', others).update({ parent_id: rootId })
    try {
      const atRoot = await asJson(
        client.post('/resources/supplier_visits').loginAs(manager.user)
      ).json({ purpose: 'زيارة عامة' })
      atRoot.assertStatus(201)
      assert.equal(await unitOf(atRoot.body().data.id), rootId)
    } finally {
      await knex()('org_units').whereIn('id', others).update({ parent_id: null })
    }
  })

  test('the client never sends the unit and the form offers no unit picker', async ({
    client,
    assert,
  }) => {
    const refused = await asJson(
      client.post('/resources/supplier_visits').loginAs(manager.user)
    ).json({ supplierId, purpose: 'وحدة من العميل', orgUnitId: southId })
    refused.assertStatus(422)
    assert.equal(refused.body().error.code, 'E_FIELD_NOT_WRITABLE')
    assert.lengthOf(
      await knex()('supplier_visits').where('purpose', 'وحدة من العميل').select('id'),
      0
    )
    const editor = await asJson(
      client.get('/resources/supplier_visits/create').loginAs(manager.user)
    )
    editor.assertStatus(200)
    assert.equal(editor.body().scopeFrom, 'supplierId')
    assert.deepEqual(editor.body().orgUnits, [])
    const keys = editor.body().fields.map((field: { key: string }) => field.key)
    assert.notInclude(keys, 'orgUnitId')
  })

  test('moving the supplier, or the category that decides, moves the visit', async ({
    client,
    assert,
  }) => {
    const create = async (body: Record<string, unknown>) => {
      const response = await asJson(
        client.post('/resources/supplier_visits').loginAs(manager.user)
      ).json(body)
      response.assertStatus(201)
      return response.body().data.id
    }
    const bySupplier = await create({ supplierId, categoryId, purpose: 'زيارة المورد' })
    const byCategory = await create({ categoryId, purpose: 'زيارة الفئة' })
    await drainOutbox()

    // The supplier moves through the normal resource update path.
    const moved = await asJson(
      client.patch(`/resources/suppliers/${supplierId}`).loginAs(manager.user)
    ).json({ orgUnitId: southId })
    moved.assertStatus(200)
    await drainOutbox()
    assert.equal(await unitOf(bySupplier), southId)
    assert.equal(await unitOf(byCategory), southId, 'the category still decides this one')

    // The category moves: only the visit it decides follows; the supplier's visit stays.
    const categoryMoved = await asJson(
      client.patch(`/resources/supply_categories/${categoryId}`).loginAs(manager.user)
    ).json({ orgUnitId: northId })
    categoryMoved.assertStatus(200)
    await drainOutbox()
    assert.equal(await unitOf(byCategory), northId)
    assert.equal(await unitOf(bySupplier), southId)

    // The move is recorded as a system write, and repeating the delivery moves nothing more.
    const activity = await knex()('activities')
      .where({ resource: 'supplier_visits', record_id: Number(byCategory), action: 'update' })
      .orderBy('id', 'desc')
      .first('changes')
    assert.include(activity.changes, { system: true, reason: 'suppliers.parent_moved' })
    assert.equal(
      await adula().resources.rehome('supply_categories', categoryId, {
        actorId: manager.user.id,
      }),
      0
    )
  })

  test('a move delivered after the supplier was deleted does not fail the event', async ({
    client,
    assert,
  }) => {
    // A supplier with visits cannot be deleted (E_HAS_DEPENDENTS), so this one has none; its
    // update event still reaches the rehome listener after the deletion.
    const supplier = await adula().resources.systemSave(
      'suppliers',
      {
        code: 'SUP-1320',
        name: 'مورد محذوف',
        commercialRegister: '1010132000',
        orgUnitId: northId,
      },
      undefined,
      { actorId: manager.user.id }
    )
    await drainOutbox()
    const moved = await asJson(
      client.patch(`/resources/suppliers/${supplier.id}`).loginAs(manager.user)
    ).json({ orgUnitId: southId })
    moved.assertStatus(200)
    const deleted = await asJson(
      client.delete(`/resources/suppliers/${supplier.id}`).loginAs(manager.user)
    ).json({ version: moved.body().data.version })
    deleted.assertStatus(200)
    const event = await knex()('outbox')
      .where({ event: 'suppliers.suppliers.updated' })
      .whereRaw("payload->>'id' = ?", [String(supplier.id)])
      .whereNull('published_at')
      .first('id')
    assert.exists(event)
    // Delivered only now: the listener consumes it without moving anything or throwing.
    await drainOutbox()
    assert.exists(
      await knex()('processed_events')
        .where({ event_id: event.id, listener: 'suppliers.rehome_suppliers_children' })
        .first()
    )
  })
})
