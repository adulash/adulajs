import { test } from '@japa/runner'
import {
  ImportBatches,
  OrgUnitsAdmin,
  ResourceRegistry,
  ResourceService,
  createResourceTable,
  defineResource,
  importCell,
  resourceSchema,
  type Actor,
  type Module,
  type Resource,
} from '../index.js'
import { admin, db, grantAdministrator, setup } from './helpers.js'
import { failure } from './helpers/failure.js'

const label = (ar: string) => ({ ar })
/** A visit names the facility it took place in: the unit itself (ADR 057 §4). */
const visits = defineResource({
  name: 'unit_field_visits',
  label: label('الزيارات'),
  recordLabel: label('زيارة'),
  scoped: true,
  fields: {
    notes: { type: 'string', label: label('ملاحظات') },
    facility: {
      type: 'orgUnit',
      types: ['facility'],
      filterable: true,
      label: label('المنشأة'),
    },
  },
  list: ['notes', 'facility'],
  form: ['notes', 'facility'],
  show: ['notes', 'facility'],
  actions: ['view', 'create', 'update', 'delete'],
})
const organization = (resources: Resource[] = [visits]): Module => ({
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
/** Works in branch A (1.2) only. */
const branchA: Actor = {
  id: 2,
  orgPaths: ['1.2'],
  permissionLevel: 0,
  rules: [{ subject: 'unit_field_visits', action: ['view', 'create', 'update', 'delete'] }],
}

test.group('The orgUnit field type (ADR 057 §4)', (group) => {
  group.setup(async () => {
    await setup()
    await grantAdministrator(1)
    // Facility FA under A, facility FB under B; A itself is of type unit.
    await db('org_units').insert([
      { id: 5, parent_id: 2, name: 'منشأة أ', type: 'facility', path: '1.2.5', code: 'FA' },
      { id: 6, parent_id: 3, name: 'منشأة ب', type: 'facility', path: '1.3.6', code: 'FB' },
      { id: 7, parent_id: 3, name: 'منشأة ج', type: 'facility', path: '1.3.7' },
    ])
    await db.raw(
      "SELECT setval(pg_get_serial_sequence('org_units','id'), (SELECT max(id) FROM org_units))"
    )
    await createResourceTable(db, visits)
  })

  test('types name declared unit types; the column restricts deleting its unit', async ({
    assert,
  }) => {
    const field = (input: Record<string, unknown>) =>
      defineResource({
        ...visits,
        name: 'other_visits',
        fields: { facility: { label: label('م'), ...input } },
        list: [],
        form: ['facility'],
        show: [],
      } as unknown as Parameters<typeof defineResource>[0])
    assert.throws(() => field({ type: 'string', types: ['facility'] }), /only orgUnit fields/)
    assert.throws(() => field({ type: 'orgUnit', types: [] }), /distinct unit type keys/)
    assert.throws(
      () => field({ type: 'orgUnit', types: ['facility', 'facility'] }),
      /distinct unit type keys/
    )
    assert.throws(
      () =>
        new ResourceRegistry().register([
          organization([field({ type: 'orgUnit', types: ['clinic'] })]),
        ]),
      /clinic, which is not a declared unit type/
    )
    const column = resourceSchema(visits).columns.find((entry) => entry.field === 'facility')
    assert.deepInclude(column, { type: 'integer', references: 'org_units' })
    const [constraint] = await db('pg_constraint')
      .where({ conname: 'unit_field_visits_facility_foreign' })
      .select(db.raw('pg_get_constraintdef(oid) AS definition'))
    assert.match(constraint.definition, /REFERENCES org_units\(id\) ON DELETE RESTRICT/)
  })

  test('a user write takes a unit in scope of an allowed type; systemSave skips scope only', async ({
    assert,
  }) => {
    const visit = await service.save('unit_field_visits', branchA, {
      orgUnitId: 2,
      notes: 'أولى',
      facility: 5,
    })
    assert.equal(visit.facility, 5)
    // Outside the actor's scope, and in scope but of another type: both refused.
    for (const facility of [6, 4, 999]) {
      const refused = await failure(() =>
        service.save('unit_field_visits', branchA, { orgUnitId: 2, facility })
      )
      assert.equal(refused.status, 422, String(facility))
      assert.equal(refused.code, 'E_ORG_UNIT_VALUE', String(facility))
      assert.include(refused.message, 'facility')
    }
    // Module code may name a unit outside any scope, never one of another type.
    const system = await service.systemSave(
      'unit_field_visits',
      { orgUnitId: 2, notes: 'نظام', facility: 6 },
      undefined,
      { actorId: 1 }
    )
    const wrongType = await failure(() =>
      service.systemSave('unit_field_visits', { orgUnitId: 2, facility: 4 }, undefined, {
        actorId: 1,
      })
    )
    assert.equal(wrongType.code, 'E_ORG_UNIT_VALUE')
    // An unchanged value never blocks other edits by a user who could not choose it.
    const edited = await service.save(
      'unit_field_visits',
      branchA,
      { notes: 'تعديل' },
      Number(system.id)
    )
    assert.equal(edited.facility, 6)
    const changed = await failure(() =>
      service.save('unit_field_visits', branchA, { facility: 7 }, Number(system.id))
    )
    assert.equal(changed.code, 'E_ORG_UNIT_VALUE')
    // A list filters by several units at once, as by several users.
    const filtered = await service.list('unit_field_visits', admin, {
      filters: { facility: { in: ['5', '6'] } },
    })
    assert.sameMembers(
      filtered.data.map((row) => Number(row.facility)),
      [5, 6]
    )
    // Reads name the unit with its code, as the unit's own name is shown.
    const shown = await service.show('unit_field_visits', Number(visit.id), branchA)
    assert.deepInclude(shown.related.facility[0], { id: 5, code: 'FA', _title: 'منشأة أ (FA)' })
  })

  test('the picker lists units in the actor scope of the allowed types', async ({ assert }) => {
    const mine = await service.relationOptions('unit_field_visits', 'facility', branchA)
    assert.deepEqual(mine.data, [{ value: '5', label: 'منشأة أ (FA) — Root / A' }])
    const all = await service.relationOptions('unit_field_visits', 'facility', admin)
    assert.deepEqual(
      all.data.map((option) => option.value),
      ['5', '6', '7']
    )
    // Search matches the code case-insensitively, and the name.
    const byCode = await service.relationOptions('unit_field_visits', 'facility', admin, {
      search: 'fb',
    })
    assert.deepEqual(
      byCode.data.map((option) => option.value),
      ['6']
    )
    const byName = await service.relationOptions('unit_field_visits', 'facility', admin, {
      search: 'ج',
    })
    assert.deepEqual(
      byName.data.map((option) => option.value),
      ['7']
    )
    // A requested default outside the picker is dropped; one inside it is labelled.
    const outside = await service.editor('unit_field_visits', branchA, undefined, {
      defaults: { facility: '6' },
    })
    assert.isUndefined(outside.defaults.facility)
    const inside = await service.editor('unit_field_visits', branchA, undefined, {
      defaults: { facility: '5' },
    })
    assert.equal(inside.defaults.facility, 5)
    assert.equal(inside.options.facility[0].label, 'منشأة أ (FA) — Root / A')
  })

  test('CSV import names the unit by its code', async ({ assert }) => {
    const field = visits.fields.facility
    assert.equal(importCell(field, ' fa ', new Map([['fa', '5']])), 5)
    assert.throws(() => importCell(field, 'XX', new Map()), /لا توجد وحدة بهذا الرمز/)
    const imports = new ImportBatches(db, registry, service, { load: async () => branchA })
    const csv =
      '﻿ملاحظات,المنشأة,الوحدة التنظيمية (رقم)\nأولى,fa,2\nثانية,FB,2\nثالثة,XX,2\nرابعة,,2\n'
    const batch = await imports.create('unit_field_visits', branchA, {
      fileName: 'visits.csv',
      content: csv,
    })
    assert.deepEqual(batch.mapping, { 0: 'notes', 1: 'facility', 2: 'orgUnitId' })
    await imports.start(batch.id, branchA, batch.mapping)
    assert.deepInclude(await imports.process(), { processed: 4, created: 2, failed: 2 })
    const rows = await db('unit_field_visits')
      .whereIn('notes', ['أولى', 'رابعة'])
      .whereNotNull('created_at')
      .orderBy('id', 'desc')
      .select('notes', 'facility')
    assert.deepInclude(rows, { notes: 'أولى', facility: 5 })
    assert.deepInclude(rows, { notes: 'رابعة', facility: null })
    // FB lies outside branch A: it reads exactly like an unknown code, never revealing it.
    const done = await imports.show(batch.id, branchA)
    const messages = (done.errors as { row: number; message: string }[]).map((e) => e.message)
    assert.lengthOf(messages, 2)
    assert.equal(messages[0], messages[1])
    assert.include(messages[0], 'لا توجد وحدة بهذا الرمز')
  })

  test("with orgUnitCode unique 'type' only a single-type orgUnit field imports by code", async ({
    assert,
  }) => {
    // A code unique per type names one unit only when the field allows exactly one type.
    const places = defineResource({
      name: 'unit_code_type_places',
      label: label('الأماكن'),
      recordLabel: label('مكان'),
      scoped: true,
      fields: {
        notes: { type: 'string', label: label('ملاحظات') },
        facility: { type: 'orgUnit', types: ['facility'], label: label('المنشأة') },
        place: { type: 'orgUnit', types: ['unit', 'facility'], label: label('المكان') },
        anywhere: { type: 'orgUnit', label: label('أي وحدة') },
      },
      list: ['notes'],
      form: ['notes', 'facility', 'place', 'anywhere'],
      show: ['notes'],
      actions: ['view', 'create', 'update', 'delete'],
    })
    const placesActor: Actor = {
      ...branchA,
      rules: [{ subject: 'unit_code_type_places', action: ['view', 'create', 'update'] }],
    }
    const loader = { load: async () => placesActor }
    const keys = (scoped: ResourceRegistry) =>
      new ImportBatches(db, scoped, new ResourceService(db, scoped), loader)
        .targets('unit_code_type_places', placesActor)
        .map((target) => target.key)
        .filter((key) => key !== 'orgUnitId')
    const perType = new ResourceRegistry().register([
      { ...organization([places]), orgUnitCode: { unique: 'type' } },
    ])
    const perSystem = new ResourceRegistry().register([organization([places])])
    assert.deepEqual(keys(perType), ['notes', 'facility'])
    assert.deepEqual(keys(perSystem), ['notes', 'facility', 'place', 'anywhere'])

    // A mapping that names a refused column is refused at start.
    await createResourceTable(db, places)
    const imports = new ImportBatches(db, perType, new ResourceService(db, perType), loader)
    const batch = await imports.create('unit_code_type_places', placesActor, {
      fileName: 'places.csv',
      content: 'ملاحظات,المكان\nأولى,FA\n',
    })
    assert.deepEqual(batch.mapping, { 0: 'notes' })
    const refused = await failure(() =>
      imports.start(batch.id, placesActor, { 0: 'notes', 1: 'place' })
    )
    assert.equal(refused.status, 422)
    assert.equal(refused.code, 'E_IMPORT_MAPPING')
  })

  test('a referenced unit is neither deleted nor retyped to a type the field refuses', async ({
    assert,
  }) => {
    const refused = await failure(() => units.delete(1, 5))
    assert.equal(refused.status, 409)
    assert.equal(refused.code, 'E_ORG_HAS_REFERENCES')
    assert.include(refused.message, 'الزيارات')
    const retyped = await failure(() => units.retype(1, 6, 'unit'))
    assert.equal(retyped.code, 'E_ORG_TYPE_CONFLICT')
    assert.include(retyped.message, 'المنشأة')
    assert.include(retyped.message, 'الزيارات')
    // A soft-deleted record still refers to its unit; once nothing does, the unit goes.
    await service.save('unit_field_visits', admin, { orgUnitId: 3, facility: 7 })
    await db('unit_field_visits').where('facility', 7).update({ deleted_at: db.fn.now() })
    const deleted = await failure(() => units.delete(1, 7))
    assert.equal(deleted.code, 'E_ORG_HAS_REFERENCES')
    await db('unit_field_visits').where('facility', 7).delete()
    await units.delete(1, 7)
    assert.isUndefined(await db('org_units').where('id', 7).first())
  })
})
