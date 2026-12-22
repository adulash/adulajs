import { test } from '@japa/runner'
import { RecordCollaboration, ResourceService, type Actor } from '../index.js'
import { admin, db, reader, registry, setup } from './helpers.js'
import { failure } from './helpers/failure.js'
import { addUserProfileColumns, outsider as anOutsider, seedActor } from './helpers/actors.js'

// #124: mention candidates with the same name are told apart by their roles and units, and
// the picker may ask for up to 25 of them.
test.group('Mention candidate detail and limit (#124)', (group) => {
  const outsider = anOutsider()
  const actors = new Map<number, Actor>([admin, reader, outsider].map((actor) => [actor.id, actor]))
  const loader = { load: async (id: number) => actors.get(id)! }
  const service = () => new ResourceService(db, registry)
  const collaboration = () => new RecordCollaboration(db, service(), loader)
  let orderId: number
  /** Users of unit 1.2 who may read its orders, and so the record below. */
  const colleague = (id: number): Actor => ({
    id,
    orgPaths: ['1.2'],
    permissionLevel: 0,
    rules: [{ subject: 'orders', action: 'view' }],
  })

  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor(admin, { fullName: 'مدير النظام' })
    await seedActor(reader, { fullName: 'سارة القارئة' })
    await seedActor(outsider, { email: 'outsider@example.test', fullName: 'خالد الخارجي' })
    await db('org_units').where('id', 2).update({ name: 'المالية' })
    await db('org_units').where('id', 3).update({ name: 'المشتريات' })
    await db('org_units').where('id', 4).update({ name: 'الرواتب' })
    await db('org_units').insert({
      id: 5,
      parent_id: 2,
      name: 'الخزينة',
      type: 'unit',
      path: '1.2.5',
    })
    const role = async (name: string) => {
      const [row] = await db('roles').insert({ name }).returning('id')
      return Number(row.id)
    }
    const manager = await role('مدير')
    const accountant = await role('محاسب')
    const auditor = await role('مراجع')
    const buyer = await role('مشترٍ')
    // Two colleagues named alike: one manages Finance, the other audits payroll and also
    // buys for Purchasing, a unit outside the reader's scope.
    for (const id of [10, 11]) {
      actors.set(id, colleague(id))
      await seedActor({ id }, { email: `twin${id}@example.test`, fullName: 'سامي الحربي' })
    }
    await db('user_roles').insert([
      { user_id: 10, role_id: manager },
      { user_id: 11, role_id: auditor, org_unit_id: 4 },
      { user_id: 11, role_id: buyer, org_unit_id: 3 },
    ])
    await db('user_org_units').insert([
      { user_id: 10, org_unit_id: 2 },
      { user_id: 11, org_unit_id: 4 },
      { user_id: 11, org_unit_id: 3 },
    ])
    // A colleague with three roles and three units: the detail names two of each.
    actors.set(12, colleague(12))
    await seedActor({ id: 12 }, { email: 'busy@example.test', fullName: 'نوال المتعددة' })
    await db('user_roles').insert([
      { user_id: 12, role_id: manager },
      { user_id: 12, role_id: accountant, org_unit_id: 2 },
      { user_id: 12, role_id: auditor, org_unit_id: 5 },
    ])
    await db('user_org_units').insert([
      { user_id: 12, org_unit_id: 2 },
      { user_id: 12, org_unit_id: 4 },
      { user_id: 12, org_unit_id: 5 },
    ])
    // Thirty readers named «زميل NN», and five users of unit 1.3 who cannot read the order.
    for (let index = 0; index < 30; index++) {
      const id = 100 + index
      actors.set(id, colleague(id))
      await seedActor(
        { id },
        { email: `peer${id}@example.test`, fullName: `زميل ${String(index).padStart(2, '0')}` }
      )
    }
    for (let index = 0; index < 5; index++) {
      const id = 200 + index
      actors.set(id, { ...outsider, id })
      await seedActor({ id }, { email: `away${id}@example.test`, fullName: `زميل بعيد ${index}` })
    }
    const saved = await service().save('orders', admin, { notes: 'عقد التوريد', orgUnitId: 2 })
    orderId = Number(saved.id)
  })

  const find = async (actor: Actor, search: string, limit?: number | string | null) =>
    collaboration().mentionCandidates('orders', orderId, actor, search, { limit })

  test('two colleagues with the same name show different details', async ({ assert }) => {
    const twins = await find(reader, 'سامي')
    assert.deepEqual(
      twins.map((user) => [user.id, user.name, user.detail]),
      [
        [10, 'سامي الحربي', 'مدير · المالية'],
        // The Purchasing role and unit sit outside the reader's scope (unit 1.2): not named.
        [11, 'سامي الحربي', 'مراجع · الرواتب'],
      ]
    )
    // The administrator works at the root, so every unit is within scope.
    const seen = await find(admin, 'سامي')
    assert.equal(seen.find((user) => user.id === 11)?.detail, 'مراجع، مشترٍ · الرواتب، المشتريات')
  })

  test('the detail names at most two roles and two units', async ({ assert }) => {
    const [busy] = await find(reader, 'نوال')
    // Sorted by name: الخزينة, الرواتب, المالية and محاسب, مدير, مراجع.
    assert.equal(busy.detail, 'محاسب، مدير · الخزينة، الرواتب')
  })

  test('a user without roles or units has no detail', async ({ assert }) => {
    const [peer] = await find(reader, 'زميل 00')
    assert.equal(peer.id, 100)
    assert.isNull(peer.detail)
  })

  test('an actor without units sees deployment-wide roles only', async ({ assert }) => {
    // Unscoped customers can be read without a unit; the actor and the candidates may read
    // them for this test only.
    const readers = [10, 11, 12].map((id) => actors.get(id)!)
    const withCustomers = (actor: Actor): Actor => ({
      ...actor,
      rules: [...actor.rules, { subject: 'customers', action: 'view' }],
    })
    for (const actor of readers) actors.set(actor.id, withCustomers(actor))
    const unplaced: Actor = { ...withCustomers(reader), orgPaths: [] }
    actors.set(unplaced.id, unplaced)
    try {
      const saved = await service().save('customers', admin, { name: 'مورد الإشارات' })
      const search = (term: string) =>
        collaboration().mentionCandidates('customers', Number(saved.id), unplaced, term)
      const candidates = [...(await search('سامي')), ...(await search('نوال'))]
      assert.sameMembers(
        candidates.map((user) => user.id),
        [10, 11, 12]
      )
      const detail = (id: number) => candidates.find((user) => user.id === id)?.detail
      // 10 manages deployment-wide; its Finance membership is not named.
      assert.equal(detail(10), 'مدير')
      // 11 holds roles only at units (Payroll, Purchasing): nothing is named.
      assert.isNull(detail(11))
      // 12 manages deployment-wide; its unit-bound roles and units are not named.
      assert.equal(detail(12), 'مدير')
    } finally {
      for (const actor of readers) actors.set(actor.id, actor)
      actors.set(reader.id, reader)
    }
  })

  test('ten by default, up to 25 when asked, still only readers of the record', async ({
    assert,
  }) => {
    assert.lengthOf(await find(reader, 'زميل'), 10)
    const asked = await find(reader, 'زميل', 25)
    assert.lengthOf(asked, 25)
    assert.deepEqual(
      asked.map((user) => user.id),
      Array.from({ length: 25 }, (_, index) => 100 + index)
    )
    // Users of unit 1.3 match «زميل» but cannot read the order: never offered.
    const all = await find(reader, 'زميل', '25')
    assert.isTrue(all.every((user) => user.id < 200))
    const away = await find(reader, 'بعيد', 25)
    assert.lengthOf(away, 0)
  })

  test('limit is clamped to 1..25 and a malformed one falls back to ten', async ({ assert }) => {
    assert.lengthOf(await find(reader, 'زميل', 500), 25)
    assert.lengthOf(await find(reader, 'زميل', 0), 1)
    assert.lengthOf(await find(reader, 'زميل', -3), 1)
    assert.lengthOf(await find(reader, 'زميل', 'many'), 10)
    assert.lengthOf(await find(reader, 'زميل', null), 10)
    assert.lengthOf(await find(reader, 'زميل', ''), 10)
  })

  test('the outsider still cannot list candidates of the record', async ({ assert }) => {
    const error = await failure(() => find(outsider, '', 25))
    assert.equal(error.status, 404)
  })
})
