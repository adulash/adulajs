import { test } from '@japa/runner'
import { OrgUnitsAdmin, ResourceRegistry, type Module } from '../index.js'
import { diagnoseOrgUnitCode } from '../src/commands/doctor.js'
import {
  orgUnitCodeDuplicates,
  orgUnitCodeIndexScope,
  orgUnitCodeMigrationSource,
} from '../src/database/org_unit_code.js'
import { db, grantAdministrator, setup } from './helpers.js'
import { failure } from './helpers/failure.js'

const label = (ar: string) => ({ ar })
const organization = (unique?: 'system' | 'type'): Module => ({
  name: 'organization',
  label: label('الهيكل'),
  dependsOn: [],
  resources: [],
  orgUnitTypes: [
    { key: 'root', label: label('الجذر') },
    { key: 'unit', label: label('وحدة') },
    { key: 'network', label: label('شبكة') },
    { key: 'sector', label: label('قطاع') },
  ],
  ...(unique ? { orgUnitCode: { unique } } : {}),
})
/** The statements the generated migration runs, for the scope it targets. */
const switchIndex = async (scope: 'system' | 'type') => {
  const source = orgUnitCodeMigrationSource(scope)
  const create = /'(CREATE UNIQUE INDEX [^']+)'/.exec(source)![1]
  await db.raw('DROP INDEX IF EXISTS org_units_code_unique')
  await db.raw(create)
}

test.group('Organization unit codes (ADR 057 §3)', (group) => {
  const strict = new OrgUnitsAdmin(db, new ResourceRegistry().register([organization()]))
  const perType = new OrgUnitsAdmin(db, new ResourceRegistry().register([organization('type')]))
  const code = async (run: () => Promise<unknown>) => {
    const error = await failure(run)
    return error.code
  }
  group.setup(async () => {
    await setup()
    await grantAdministrator(1)
    await db.raw(
      "SELECT setval(pg_get_serial_sequence('org_units','id'), (SELECT max(id) FROM org_units))"
    )
  })
  group.each.setup(async () => {
    await db('org_units').whereNotIn('id', [1, 2, 3, 4]).delete()
    await db('org_units').update({ code: null })
    await switchIndex('system')
  })

  test('the registry takes one scope from the organization module, system by default', ({
    assert,
  }) => {
    assert.equal(new ResourceRegistry().register([organization()]).orgUnitCodeScope(), 'system')
    assert.equal(new ResourceRegistry().register([organization('type')]).orgUnitCodeScope(), 'type')
    const other: Module = {
      name: 'other',
      label: label('آخر'),
      dependsOn: [],
      resources: [],
      orgUnitCode: { unique: 'system' },
    }
    assert.throws(
      () => new ResourceRegistry().register([organization(), other]),
      /only the organization application/
    )
    assert.throws(
      () =>
        new ResourceRegistry().register([
          { ...other, orgUnitCode: { unique: 'unit' as 'system' } },
        ]),
      /'system' or 'type'/
    )
  })

  test('system scope: one code names one unit, without case; empty means none', async ({
    assert,
  }) => {
    const khn = await strict.create(1, { parentId: 1, name: 'خان', type: 'network', code: ' KHN ' })
    const row = await db('org_units').where('id', khn.id).first()
    assert.equal(row.code, 'KHN')
    assert.equal(
      await code(() =>
        strict.create(1, { parentId: 1, name: 'قطاع', type: 'sector', code: 'khn' })
      ),
      'E_ORG_CODE_TAKEN'
    )
    assert.equal(await code(() => strict.setCode(1, 2, 'Khn')), 'E_ORG_CODE_TAKEN')
    assert.equal(await code(() => strict.setCode(1, 2, 'A B')), 'E_ORG_CODE')
    assert.equal(await code(() => strict.setCode(1, 2, 'x'.repeat(33))), 'E_ORG_CODE')
    // Units without a code never collide.
    await strict.setCode(1, 2, '')
    await strict.setCode(1, 3, null)
    await strict.setCode(1, 2, 'RYD')
    const log = await db('activities')
      .where({ resource: 'core.org_units', record_id: 2, action: 'code' })
      .orderBy('id', 'desc')
      .first()
    assert.deepEqual(log.changes, { from: null, to: 'RYD' })
    const tree = await strict.tree()
    const [unit] = tree.filter((node) => node.id === 2)
    assert.equal(unit.code, 'RYD')
  })

  test('type scope: a code repeats across types but not within one', async ({ assert }) => {
    await switchIndex('type')
    assert.equal(await orgUnitCodeIndexScope(db), 'type')
    await perType.create(1, { parentId: 1, name: 'شبكة خان', type: 'network', code: 'KHN' })
    const sector = await perType.create(1, {
      parentId: 1,
      name: 'قطاع خان',
      type: 'sector',
      code: 'KHN',
    })
    assert.equal(
      await code(() =>
        perType.create(1, { parentId: 1, name: 'شبكة أخرى', type: 'network', code: 'khn' })
      ),
      'E_ORG_CODE_TAKEN'
    )
    // Retyping the sector to a network would make two networks share KHN.
    const retype = await failure(() => perType.retype(1, sector.id, 'network'))
    assert.equal(retype.code, 'E_ORG_TYPE_CONFLICT')
    assert.include(retype.message, 'KHN')
    // Until the project migration switches the index, the stricter kit index answers the
    // same 409 for a unit of a third type.
    await db('org_units').where('id', sector.id).update({ code: null })
    await switchIndex('system')
    assert.equal(await code(() => perType.setCode(1, 2, 'KHN')), 'E_ORG_CODE_TAKEN')
  })

  test('the doctor checks the index against the scope and names shared codes', async ({
    assert,
  }) => {
    const pass = await diagnoseOrgUnitCode(db, 'system')
    assert.equal(pass.status, 'pass', pass.message)
    const differs = await diagnoseOrgUnitCode(db, 'type')
    assert.equal(differs.status, 'fail')
    assert.include(differs.message, 'adula:resource:migration org_units')
    // With a per-type index, two types share KHN; switching to system must name it.
    await switchIndex('type')
    await db('org_units').where('id', 2).update({ type: 'network', code: 'KHN' })
    await db('org_units').where('id', 3).update({ type: 'sector', code: 'khn' })
    assert.deepEqual(await orgUnitCodeDuplicates(db, 'system'), ['KHN'])
    assert.deepEqual(await orgUnitCodeDuplicates(db, 'type'), [])
    const blocked = await diagnoseOrgUnitCode(db, 'system')
    assert.equal(blocked.status, 'fail')
    assert.include(blocked.message, 'KHN')
    // The generated migration refuses the switch while they share it.
    const source = orgUnitCodeMigrationSource('system')
    assert.include(source, 'GROUP BY lower(code) HAVING count(*) > 1')
    assert.include(source, 'CREATE UNIQUE INDEX org_units_code_unique ON org_units (lower(code))')
    await db.raw('DROP INDEX org_units_code_unique')
    assert.equal(await orgUnitCodeIndexScope(db), 'missing')
    // Before the kit migration runs there is no column: the doctor reports it, not a crash.
    await db.raw('ALTER TABLE org_units DROP COLUMN code')
    const unmigrated = await diagnoseOrgUnitCode(db, 'system')
    assert.equal(unmigrated.status, 'fail')
    assert.include(unmigrated.message, 'migration:run')
  })
})
