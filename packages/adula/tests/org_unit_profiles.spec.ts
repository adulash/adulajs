import { test } from '@japa/runner'
import {
  OrgUnitsAdmin,
  ResourceRegistry,
  ResourceService,
  createResourceTable,
  defineResource,
  resourceSchema,
  type Actor,
  type Module,
  type Resource,
} from '../index.js'
import { diagnoseOrgUnitProfiles } from '../src/commands/doctor.js'
import { resourceSnapshot } from '../src/commands/snapshot.js'
import { admin, db, grantAdministrator, setup } from './helpers.js'
import { failure } from './helpers/failure.js'

const label = (ar: string) => ({ ar })
const facilityProfiles = defineResource({
  name: 'facility_profiles',
  label: label('ملف المنشأة'),
  recordLabel: label('ملف منشأة'),
  scoped: true,
  orgUnitProfile: { types: ['facility'] },
  fields: {
    tradeName: { type: 'string', label: label('الاسم التجاري') },
    beds: { type: 'integer', label: label('الأسرّة') },
  },
  list: ['tradeName', 'beds'],
  form: ['tradeName', 'beds'],
  show: ['tradeName', 'beds'],
  actions: ['view', 'create', 'update', 'delete'],
})
const organization = (resources: Resource[] = [facilityProfiles]): Module => ({
  name: 'organization',
  label: label('الهيكل'),
  dependsOn: [],
  resources,
  orgUnitTypes: [
    { key: 'root', label: label('الجذر') },
    { key: 'unit', label: label('وحدة') },
    { key: 'facility', label: label('منشأة') },
  ],
})
const registry = new ResourceRegistry().register([organization()])
const service = new ResourceService(db, registry)
const units = new OrgUnitsAdmin(db, registry)
/** Reads profiles in branch B (1.3) only. */
const branchReader: Actor = {
  id: 2,
  orgPaths: ['1.3'],
  permissionLevel: 0,
  rules: [{ subject: 'facility_profiles', action: 'view' }],
}
const profileOf = (input: Partial<Parameters<typeof defineResource>[0]>) =>
  ({
    name: 'other_profiles',
    label: label('ملف آخر'),
    scoped: true,
    orgUnitProfile: {},
    fields: { notes: { type: 'string', label: label('ملاحظات') } },
    list: [],
    form: [],
    show: [],
    actions: ['view'],
    ...input,
  }) as Parameters<typeof defineResource>[0]

test.group('Organization unit profiles (ADR 057 §2)', (group) => {
  group.setup(async () => {
    await setup()
    await grantAdministrator(1)
    await db('org_units').insert([
      { id: 5, parent_id: 2, name: 'منشأة أ', type: 'facility', path: '1.2.5', code: 'FA' },
      { id: 6, parent_id: 3, name: 'منشأة ب', type: 'facility', path: '1.3.6' },
    ])
    await db.raw(
      "SELECT setval(pg_get_serial_sequence('org_units','id'), (SELECT max(id) FROM org_units))"
    )
    await createResourceTable(db, facilityProfiles)
  })

  test('a profile is scoped, takes its unit directly and stores no structural fact', ({
    assert,
  }) => {
    for (const key of ['name', 'type', 'code', 'parentId', 'path', 'kind'])
      assert.throws(
        () =>
          defineResource(profileOf({ fields: { [key]: { type: 'string', label: label('ح') } } })),
        /E_PROFILE_STRUCTURAL_FIELD/
      )
    assert.throws(() => defineResource(profileOf({ scoped: false })), /requires scoped: true/)
    assert.throws(
      () =>
        defineResource(
          profileOf({
            fields: {
              site: {
                type: 'belongsTo',
                resource: 'facility_profiles',
                required: true,
                label: label('م'),
              },
            },
            scope: { from: 'site' },
          })
        ),
      /not scope.from/
    )
    // Declared types only, and no profile links another profile.
    assert.throws(
      () =>
        new ResourceRegistry().register([
          organization([defineResource(profileOf({ orgUnitProfile: { types: ['clinic'] } }))]),
        ]),
      /clinic, which is not a declared unit type/
    )
    assert.throws(
      () =>
        new ResourceRegistry().register([
          organization([
            facilityProfiles,
            defineResource(
              profileOf({
                fields: {
                  facility: { type: 'belongsTo', resource: 'facility_profiles', label: label('م') },
                },
              })
            ),
          ]),
        ]),
      /does not link another profile/
    )
    assert.deepEqual(
      registry.orgUnitProfiles().map((resource) => resource.name),
      ['facility_profiles']
    )
    // The one-per-unit index is part of the table definition and of a generated migration.
    assert.include(
      resourceSchema(facilityProfiles).unique.map((index) => index.name),
      'facility_profiles_org_unit_id_active_unique'
    )
    assert.deepEqual(resourceSnapshot(facilityProfiles).orgUnitProfile, {})
  })

  test('one live profile per unit, of an allowed type, its unit fixed', async ({ assert }) => {
    const profile = await service.save('facility_profiles', admin, {
      orgUnitId: 5,
      tradeName: 'مستشفى أ',
      beds: 40,
    })
    const second = await failure(() =>
      service.save('facility_profiles', admin, { orgUnitId: 5, tradeName: 'ثانٍ' })
    )
    assert.equal(second.status, 409)
    assert.equal(second.code, 'E_DUPLICATE')
    const wrongType = await failure(() =>
      service.save('facility_profiles', admin, { orgUnitId: 2, tradeName: 'وحدة' })
    )
    assert.equal(wrongType.status, 422)
    assert.equal(wrongType.code, 'E_PROFILE_TYPE')
    const moved = await failure(() =>
      service.save('facility_profiles', admin, { orgUnitId: 6 }, Number(profile.id))
    )
    assert.equal(moved.status, 422)
    assert.equal(moved.code, 'E_PROFILE_UNIT_FIXED')
    await service.save('facility_profiles', admin, { beds: 45 }, Number(profile.id))
    // The record names its unit with code and type label.
    const shown = await service.show('facility_profiles', Number(profile.id), admin)
    assert.deepInclude(shown.related.orgUnitId[0], {
      id: 5,
      name: 'منشأة أ',
      code: 'FA',
      type: 'facility',
      typeLabel: 'منشأة',
      _title: 'منشأة أ (FA)',
    })
  })

  test('the unit page reads only the profiles the reader may view', async ({ assert }) => {
    const forAdmin = await service.orgUnitProfiles(5, admin)
    assert.lengthOf(forAdmin, 1)
    assert.equal(forAdmin[0].resource, 'facility_profiles')
    assert.equal(forAdmin[0].profile?.data.beds, 45)
    assert.isFalse(forAdmin[0].canCreate)
    const missing = await service.orgUnitProfiles(6, admin)
    assert.isNull(missing[0].profile)
    assert.isTrue(missing[0].canCreate)
    // A unit outside the profile's types has no tab.
    assert.lengthOf(await service.orgUnitProfiles(2, admin), 0)
    // A reader of branch B learns nothing of branch A's unit: it answers like a missing one.
    const outside = await failure(() => service.orgUnitProfiles(5, branchReader))
    assert.equal(outside.status, 404)
    // In scope, a profile the reader may not view is shown like a missing one.
    const narrow = {
      ...branchReader,
      orgPaths: ['1'],
      rules: [{ subject: 'facility_profiles', action: 'view', conditions: { beds: 0 } }],
    } as Actor
    const hidden = await service.orgUnitProfiles(5, narrow)
    assert.isNull(hidden[0].profile)
    assert.isFalse(hidden[0].canCreate)
    // A reader without the resource has no tab at all.
    assert.lengthOf(await service.orgUnitProfiles(6, { ...branchReader, rules: [] }), 0)
    const missing999 = await failure(() => service.orgUnitProfiles(999, admin))
    assert.equal(missing999.status, 404)
    // Moving the unit changes nothing in the profile; its visibility follows the unit.
    await units.move(1, 5, 3)
    const followed = await service.orgUnitProfiles(5, branchReader)
    assert.equal(followed[0].profile?.data.beds, 45)
    await units.move(1, 5, 2)
  })

  test('a unit with a profile, live or deleted, is neither deleted nor retyped away', async ({
    assert,
  }) => {
    const retype = await failure(() => units.retype(1, 5, 'unit'))
    assert.equal(retype.code, 'E_ORG_TYPE_CONFLICT')
    assert.include(retype.message, 'ملف المنشأة')
    const [profile] = await db('facility_profiles').where('org_unit_id', 5).pluck('id')
    await service.transition('facility_profiles', Number(profile), admin, 'delete')
    const deleted = await failure(() => units.delete(1, 5))
    assert.equal(deleted.code, 'E_ORG_HAS_RECORDS')
    assert.include(deleted.message, 'ملف المنشأة')
    // A unit with nothing attached still leaves.
    const spare = await units.create(1, { parentId: 3, name: 'منشأة ج', type: 'facility' })
    await units.delete(1, spare.id)
    assert.isUndefined(await db('org_units').where('id', spare.id).first())
  })

  test('the doctor names a profile of a wrong type and two live profiles of one unit', async ({
    assert,
  }) => {
    await db('facility_profiles').update({ deleted_at: null })
    const pass = await diagnoseOrgUnitProfiles(db, registry.orgUnitProfiles())
    assert.equal(pass.status, 'pass', pass.message)
    // Rows written before the index or the type limit existed.
    await db.raw('DROP INDEX facility_profiles_org_unit_id_active_unique')
    const now = new Date()
    const row = { created_by: 1, updated_by: 1, created_at: now, updated_at: now }
    await db('facility_profiles').insert([
      { ...row, org_unit_id: 6, trade_name: 'أول' },
      { ...row, org_unit_id: 6, trade_name: 'ثانٍ' },
      { ...row, org_unit_id: 3, trade_name: 'وحدة' },
    ])
    const fail = await diagnoseOrgUnitProfiles(db, registry.orgUnitProfiles())
    assert.equal(fail.status, 'fail')
    assert.include(fail.message, 'outside its types')
    assert.include(fail.message, '#6')
    assert.include(fail.message, 'adula:resource:migration facility_profiles')
  })
})
