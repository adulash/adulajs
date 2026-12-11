import { test } from '@japa/runner'
import { RoleHolders } from '../index.js'
import { nearestRoleHolders } from '../src/core/role_holders.js'
import { db, setup } from './helpers.js'
import { addUserProfileColumns, seedActor } from './helpers/actors.js'

// Units from setup(): 1 root, 1.2 A, 1.3 B, 1.2.4 A's child.
test.group('RoleHolders', (group) => {
  const holders = new RoleHolders(db)
  let head = 0
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    for (const id of [3, 5, 6, 7]) await seedActor({ id }, { fullName: `مستخدم ${id}` })
    await seedActor({ id: 6 }, { disabled: true })
    const [role] = await db('roles')
      .insert({ name: 'رئيس الوحدة', key: 'unit_head' })
      .returning('id')
    head = Number(role.id)
    const [clerk] = await db('roles').insert({ name: 'كاتب', key: 'clerk' }).returning('id')
    await db('user_roles').insert([
      { user_id: 3, role_id: head, org_unit_id: 2 },
      { user_id: 5, role_id: head, org_unit_id: 1 },
      // Disabled: never a holder, so unit 1.2.4 climbs to 1.2.
      { user_id: 6, role_id: head, org_unit_id: 4 },
      // Deployment-wide: holds the role everywhere, but not «at» a unit.
      { user_id: 7, role_id: head, org_unit_id: null },
      { user_id: 3, role_id: Number(clerk.id), org_unit_id: 4 },
      { user_id: 3, role_id: Number(clerk.id), org_unit_id: null },
    ])
    await db('user_org_units').insert([
      { user_id: 2, org_unit_id: 4 },
      { user_id: 3, org_unit_id: 2 },
    ])
  })

  test('at() finds the holders at the unit or the nearest ancestor that has any', async ({
    assert,
  }) => {
    assert.deepEqual(await holders.at('1.2', 'unit_head'), [3])
    assert.deepEqual(await holders.at('1.2.4', 'unit_head'), [3])
    assert.deepEqual(await holders.at('1.3', 'unit_head'), [5])
    assert.deepEqual(await holders.at('1', 'unit_head'), [5])
    // A display name matches too, as workflow role references do.
    assert.deepEqual(await holders.at('1.2.4', 'رئيس الوحدة'), [3])
    assert.deepEqual(await holders.at('1.2.4', 'missing_role'), [])
    assert.deepEqual(await holders.at('9.99', 'unit_head'), [])
    // A path is matched by its ancestors, whether or not a unit has that exact path.
    assert.deepEqual(await holders.at('1.2.999', 'unit_head'), [3])
    // Any ltree label is a path, as unit paths created outside the kit may be.
    assert.deepEqual(await holders.at('outside_root.b-1', 'unit_head'), [])
    await assert.rejects(() => holders.at("1'; DROP TABLE roles; --", 'unit_head'), /unit path/)
    // Re-enabling the unit's own holder makes it the nearest.
    await db('users').where('id', 6).update({ disabled_at: null })
    try {
      assert.deepEqual(await holders.at('1.2.4', 'unit_head'), [6])
    } finally {
      await db('users').where('id', 6).update({ disabled_at: db.fn.now() })
    }
  })

  test('of() lists the roles effective at a unit, nearest first, then deployment-wide', async ({
    assert,
  }) => {
    const keys = (rows: Awaited<ReturnType<RoleHolders['of']>>) =>
      rows.map((row) => `${row.key}@${row.unitPath ?? '*'}`)
    assert.deepEqual(keys(await holders.of(3, '1.2.4')), [
      'clerk@1.2.4',
      'unit_head@1.2',
      'clerk@*',
    ])
    assert.deepEqual(keys(await holders.of(3, '1.2')), ['unit_head@1.2', 'clerk@*'])
    assert.deepEqual(keys(await holders.of(3, '1.3')), ['clerk@*'])
    assert.deepEqual(keys(await holders.of(5, '1.3')), ['unit_head@1'])
    assert.deepEqual(keys(await holders.of(7, '1.3')), ['unit_head@*'])
    assert.deepEqual(await holders.of(6, '1.2.4'), [])
    assert.deepEqual(await holders.of(42, '1.2'), [])
    const [first] = await holders.of(3, '1.2')
    assert.deepEqual(first, {
      roleId: head,
      key: 'unit_head',
      name: 'رئيس الوحدة',
      unitPath: '1.2',
    })
    await assert.rejects(() => holders.of(3, 'not a path'), /unit path/)
  })

  test('the workflow manager target uses the same rule over the approver’s units', async ({
    assert,
  }) => {
    // The engine asks for the approver's units and excludes the approver (ADR 044).
    assert.deepEqual(await nearestRoleHolders(db, 'unit_head', ['1.2.4'], [2]), [3])
    assert.deepEqual(await nearestRoleHolders(db, 'unit_head', ['1.2'], [3]), [5])
    // Several units: the nearest level across all of them.
    assert.deepEqual(await nearestRoleHolders(db, 'unit_head', ['1.3', '1.2.4'], []), [3])
    assert.deepEqual(await nearestRoleHolders(db, 'unit_head', [], []), [])
  })
})
