import { test } from '@japa/runner'
import { OrgUnitsAdmin, ResourceRegistry, type Module } from '../index.js'
import { diagnoseOrgUnitTypes } from '../src/commands/doctor.js'
import { db, grantAdministrator, setup } from './helpers.js'
import { failure } from './helpers/failure.js'

const label = (ar: string) => ({ ar })
/** ADR 057's example: a region at the root, facilities under regions, clinics under facilities. */
const organization: Module = {
  name: 'organization',
  label: label('الهيكل'),
  dependsOn: [],
  resources: [],
  orgUnitTypes: [
    { key: 'root', label: label('الجذر'), parents: [null] },
    { key: 'region', label: label('منطقة'), parents: ['root'] },
    { key: 'facility', label: label('منشأة'), parents: ['region'] },
    { key: 'clinic', label: label('عيادة'), parents: ['facility'] },
    // No parents: allowed anywhere, so a system can adopt types before parents.
    { key: 'unit', label: label('وحدة') },
  ],
}
const other = (orgUnitTypes: Module['orgUnitTypes']): Module => ({
  name: 'other',
  label: label('آخر'),
  dependsOn: [],
  resources: [],
  orgUnitTypes,
})

test.group('Declared organization unit types (ADR 057 §1)', (group) => {
  const registry = new ResourceRegistry().register([organization])
  const units = new OrgUnitsAdmin(db, registry)
  const free = new OrgUnitsAdmin(db, new ResourceRegistry().register([]))
  const code = async (run: () => Promise<unknown>) => {
    const error = await failure(run)
    return error.code
  }
  group.setup(async () => {
    // Units from setup(): 1 root, 1.2 A and 1.3 B and 1.2.4 Child, all of type unit.
    await setup()
    await grantAdministrator(1)
    await db.raw(
      "SELECT setval(pg_get_serial_sequence('org_units','id'), (SELECT max(id) FROM org_units))"
    )
  })

  test('the registry accepts one declaring module and refuses malformed declarations', ({
    assert,
  }) => {
    assert.deepEqual(
      registry.orgUnitTypes()?.map((type) => type.key),
      ['root', 'region', 'facility', 'clinic', 'unit']
    )
    assert.isUndefined(new ResourceRegistry().register([]).orgUnitTypes())
    const refuse = (modules: Module[], pattern: RegExp) =>
      assert.throws(() => new ResourceRegistry().register(modules), pattern)
    refuse([organization, other([{ key: 'x', label: label('س') }])], /only the organization/)
    refuse(
      [
        other([
          { key: 'a', label: label('أ') },
          { key: 'a', label: label('ب') },
        ]),
      ],
      /duplicate org unit type a/
    )
    refuse([other([{ key: 'A b', label: label('أ') }])], /invalid org unit type key/)
    refuse([other([{ key: 'a', label: { ar: '' } }])], /org unit type a/)
    refuse([other([{ key: 'a', label: label('أ'), parents: ['ghost'] }])], /unknown parent ghost/)
    refuse([other([])], /at least one type/)
  })

  test('create refuses an undeclared type and a parent the type does not allow', async ({
    assert,
  }) => {
    assert.equal(
      await code(() => units.create(1, { parentId: 1, name: 'مطبخ', type: 'kitchen' })),
      'E_ORG_TYPE'
    )
    const region = await units.create(1, { parentId: 1, name: 'الوسطى', type: 'region' })
    // A clinic directly under a region is refused; under a facility it is accepted.
    const refused = await failure(() =>
      units.create(1, { parentId: region.id, name: 'عيادة', type: 'clinic' })
    )
    assert.equal(refused.code, 'E_ORG_TYPE_PARENT')
    assert.include(refused.message, 'عيادة')
    assert.include(refused.message, 'منطقة')
    const facility = await units.create(1, {
      parentId: region.id,
      name: 'مستشفى',
      type: 'facility',
    })
    await units.create(1, { parentId: facility.id, name: 'عيادة الأسنان', type: 'clinic' })
    // A type without parents goes anywhere, the root included.
    await units.create(1, { parentId: facility.id, name: 'وحدة', type: 'unit' })
    // Without declared types, any free text is accepted as before.
    const kitchen = await free.create(1, { parentId: 1, name: 'مطبخ', type: 'kitchen' })
    await db('org_units').where('id', kitchen.id).delete()
  })

  test('move checks the parent the unit goes under', async ({ assert }) => {
    const region = await units.create(1, { parentId: 1, name: 'الشرقية', type: 'region' })
    const facility = await units.create(1, { parentId: region.id, name: 'مركز', type: 'facility' })
    const clinic = await units.create(1, { parentId: facility.id, name: 'عيادة', type: 'clinic' })
    assert.equal(await code(() => units.move(1, clinic.id, region.id)), 'E_ORG_TYPE_PARENT')
    assert.equal(await code(() => units.move(1, region.id, null)), 'E_ORG_TYPE_PARENT')
    // Under its own descendant the cycle is reported, not the type.
    assert.equal(await code(() => units.move(1, region.id, clinic.id)), 'E_ORG_CYCLE')
    const second = await units.create(1, { parentId: region.id, name: 'مركز 2', type: 'facility' })
    await units.move(1, clinic.id, second.id)
    const moved = await db('org_units').where('id', clinic.id).first()
    assert.equal(moved.parent_id, second.id)
  })

  test('retype checks the parent and every child, and logs from and to', async ({ assert }) => {
    const region = await units.create(1, { parentId: 1, name: 'الشمالية', type: 'region' })
    const facility = await units.create(1, { parentId: region.id, name: 'مجمع', type: 'facility' })
    await units.create(1, { parentId: facility.id, name: 'عيادة', type: 'clinic' })
    // The region would sit under the root as a facility: refused, naming the parent.
    const parent = await failure(() => units.retype(1, region.id, 'facility'))
    assert.equal(parent.status, 409)
    assert.equal(parent.code, 'E_ORG_TYPE_CONFLICT')
    // A facility retyped to a unit would leave its clinic under a unit: refused, naming it.
    const child = await failure(() => units.retype(1, facility.id, 'unit'))
    assert.equal(child.code, 'E_ORG_TYPE_CONFLICT')
    assert.include(child.message, 'عيادة')
    assert.equal(await code(() => units.retype(1, facility.id, 'kitchen')), 'E_ORG_TYPE')
    // A legacy unit of an undeclared type is corrected with retype.
    await db('org_units').where('id', 3).update({ type: 'branch' })
    await units.retype(1, 3, 'unit')
    const log = await db('activities')
      .where({ resource: 'core.org_units', record_id: 3, action: 'retype' })
      .first()
    assert.deepEqual(log.changes, { from: 'branch', to: 'unit' })
  })

  test('the doctor reports undeclared types and misplaced units, never rewriting them', async ({
    assert,
  }) => {
    const undeclaredSystem = await diagnoseOrgUnitTypes(db, undefined)
    assert.deepEqual(
      undeclaredSystem.map((finding) => finding.status),
      ['pass', 'pass']
    )
    const [types, parents] = await diagnoseOrgUnitTypes(db, registry.orgUnitTypes())
    // setup()'s units are of type unit (declared, anywhere) under a root of type root.
    assert.equal(types.status, 'pass', types.message)
    assert.equal(parents.status, 'pass', parents.message)
    await db('org_units').where('id', 4).update({ type: 'legacy' })
    await db('org_units').where('id', 2).update({ type: 'clinic' })
    const [undeclared, misplaced] = await diagnoseOrgUnitTypes(db, registry.orgUnitTypes())
    assert.equal(undeclared.status, 'fail')
    assert.include(undeclared.message, 'Child (#4, legacy)')
    assert.include(undeclared.message, 'retype')
    assert.equal(misplaced.status, 'fail')
    assert.include(misplaced.message, 'A (#2, clinic) under root')
    const kept = await db('org_units').where('id', 4).first()
    assert.equal(kept.type, 'legacy')
  })

  test('the structure screen receives the declared types in the current language', ({ assert }) => {
    assert.deepEqual(units.types()?.[0], { key: 'root', label: 'الجذر', parents: [null] })
    assert.deepEqual(units.types()?.[4], { key: 'unit', label: 'وحدة' })
    assert.isUndefined(free.types())
  })
})
