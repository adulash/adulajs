import { test } from '@japa/runner'
import {
  ResourceRegistry,
  ResourceService,
  createResourceTable,
  defineResource,
  type Actor,
  type RecordData,
  type Resource,
} from '../index.js'
import { diagnoseScopeParentRoles } from '../src/commands/doctor.js'
import { admin, customer, db, setup } from './helpers.js'
import { ace } from './helpers/actors.js'
import { failure, fieldFailure } from './helpers/failure.js'

// A visit lives in the unit of its site, else of its area, else the organization root (#132).
const label = (ar: string) => ({ ar, en: ar })
const place = (name: string, ar: string) =>
  defineResource({
    name,
    label: label(ar),
    scoped: true,
    fields: { name: { type: 'string', required: true, label: label('الاسم') } },
    list: ['name'],
    form: ['name'],
    show: ['name'],
    actions: ['view', 'create', 'update', 'delete'],
  })
const sites = place('scope_sites', 'المواقع')
const areas = place('scope_areas', 'المناطق')
const visitFields = {
  siteId: { type: 'belongsTo', resource: 'scope_sites', label: label('الموقع') },
  areaId: { type: 'belongsTo', resource: 'scope_areas', label: label('المنطقة') },
  note: { type: 'string', label: label('ملاحظة') },
} as const
const visitBase = {
  label: label('الزيارات'),
  scoped: true,
  fields: visitFields,
  list: ['siteId', 'areaId', 'note'],
  form: ['siteId', 'areaId', 'note'],
  show: ['siteId', 'areaId', 'note'],
  actions: ['view', 'create', 'update', 'delete'],
} as const
const visits = defineResource({
  ...visitBase,
  name: 'scope_visits',
  scope: { from: 'siteId', or: ['areaId'], fallback: 'root' },
  hooks: {
    // A hook that changes a parent moves the unit with it (R6).
    beforeSave: async (record: RecordData) => {
      if (record.note === 'area only') record.siteId = null
    },
  },
})
// The same parents without a fallback: a record needs one of them.
const calls = defineResource({
  ...visitBase,
  name: 'scope_calls',
  scope: { from: 'siteId', or: ['areaId'] },
})
const modules = (resources: Resource[]) => [
  { name: 'customers', label: customer.label, dependsOn: [], resources: [customer] },
  { name: 'places', label: label('الأماكن'), dependsOn: ['customers'], resources },
]
const registry = new ResourceRegistry().register(modules([sites, areas, visits, calls]))
const service = new ResourceService(db, registry)
// Works in unit 1.2 with every permission: the root lies outside that scope.
const writer = ace()
// May write visits and calls in 1.2 but view neither sites nor areas.
const childOnly: Actor = ace({
  rules: [{ subject: 'scope_visits', action: ['view', 'create', 'update', 'delete'] }],
})

const siteIn = (unit: number) => service.save('scope_sites', admin, { name: 's', orgUnitId: unit })
const areaIn = (unit: number) => service.save('scope_areas', admin, { name: 'a', orgUnitId: unit })
const stored = async (id: unknown, table = 'scope_visits') => {
  const row = await db(table).where('id', Number(id)).first('org_unit_id')
  return Number(row.org_unit_id)
}

test.group('Scope from the narrowest optional parent (#132)', (group) => {
  group.setup(async () => {
    await setup()
    for (const resource of [sites, areas, visits, calls]) await createResourceTable(db, resource)
  })

  test('a create without orgUnitId lands in the site, then the area, then the root unit', async ({
    assert,
  }) => {
    const site = await siteIn(4)
    const area = await areaIn(2)
    // The writer works in 1.2 and creates in the site's unit 1.2.4 without sending a unit.
    const inSite = await service.save('scope_visits', writer, {
      siteId: site.id,
      areaId: area.id,
    })
    assert.equal(inSite.orgUnitId, 4)
    const inArea = await service.save('scope_visits', writer, { areaId: area.id })
    assert.equal(inArea.orgUnitId, 2)
    const atRoot = await service.save('scope_visits', admin, { note: 'head office' })
    assert.equal(atRoot.orgUnitId, 1)
    // Explicit nulls count as empty parents.
    const nulls = await service.save('scope_visits', writer, { siteId: null, areaId: area.id })
    assert.equal(nulls.orgUnitId, 2)
  })

  test('the client never chooses the unit and the form has no unit picker', async ({ assert }) => {
    const site = await siteIn(2)
    const error = await failure(
      service.save('scope_visits', writer, { siteId: site.id, orgUnitId: 2 })
    )
    assert.equal(error.status, 422)
    assert.equal(error.code, 'E_FIELD_NOT_WRITABLE')
    const editor = await service.editor('scope_visits', writer)
    assert.equal(editor.scopeFrom, 'siteId')
    assert.deepEqual(editor.orgUnits, [])
  })

  test('without any parent: one root, several roots, a root out of scope, no fallback', async ({
    assert,
  }) => {
    // The root lies outside the writer's scope: a 422 naming the first parent.
    const outside = await fieldFailure(service.save('scope_visits', writer, { note: 'none' }))
    assert.equal(outside.status, 422)
    assert.deepEqual(
      outside.messages.map((entry) => [entry.field, entry.rule]),
      [['siteId', 'required']]
    )
    // Without a fallback every create needs a parent, whatever the writer's scope.
    const missing = await fieldFailure(service.save('scope_calls', admin, { note: 'none' }))
    assert.equal(missing.status, 422)
    assert.deepEqual(
      missing.messages.map((entry) => entry.field),
      ['siteId']
    )
    // A record placed at the root while there was one root.
    const rooted = await service.save('scope_visits', admin, { note: 'rooted' })
    assert.equal(rooted.orgUnitId, 1)
    // Several roots: the root is not guessed.
    await db('org_units').insert({ id: 90, name: 'Other', type: 'root', path: '90' })
    try {
      const several = await failure(service.save('scope_visits', admin, { note: 'none' }))
      assert.equal(several.status, 422)
      assert.equal(several.code, 'E_SCOPE_ROOT')
      assert.include(several.message, 'أكثر من وحدة جذر')
      // An update that still names no parent keeps the stored unit (#130).
      const kept = await service.save('scope_visits', admin, { note: 'kept' }, Number(rooted.id))
      assert.equal(kept.orgUnitId, 1)
      assert.equal(await stored(rooted.id), 1)
      // A parent still decides with several roots.
      const area = await areaIn(3)
      const placed = await service.save('scope_visits', admin, { areaId: area.id })
      assert.equal(placed.orgUnitId, 3)
    } finally {
      await db('org_units').where('id', 90).delete()
    }
    // No root at all (unit 1 made a child inside a rolled-back transaction): no unit to take.
    const none = await db
      .transaction(async (trx) => {
        await trx('org_units').where('id', 1).update({ parent_id: 2 })
        const answer = await failure(
          service.systemSave('scope_visits', { note: 'none' }, undefined, {
            actorId: admin.id,
            trx,
          })
        )
        throw Object.assign(new Error('rollback'), { answer })
      })
      .catch((error: { answer?: Awaited<ReturnType<typeof failure>> }) => error.answer!)
    assert.equal(none.status, 422)
    assert.equal(none.code, 'E_SCOPE_ROOT')
    assert.include(none.message, 'لا توجد وحدة جذر')
    const restored = await db('org_units').where('id', 1).first('parent_id')
    assert.isNull(restored.parent_id)
    const before = await db('scope_visits').count<{ count: string }[]>('* as count')
    const single = await service.save('scope_visits', admin, { note: 'one root' })
    assert.equal(single.orgUnitId, 1)
    const after = await db('scope_visits').count<{ count: string }[]>('* as count')
    assert.equal(Number(after[0].count), Number(before[0].count) + 1)
  })

  test('a deciding parent the writer cannot view is a 422 naming that field', async ({
    assert,
  }) => {
    const site = await siteIn(2)
    const area = await areaIn(2)
    for (const [values, field] of [
      [{ siteId: site.id }, 'siteId'],
      [{ areaId: area.id }, 'areaId'],
      [{ areaId: 999_999 }, 'areaId'],
    ] as const) {
      const refused = await fieldFailure(service.save('scope_visits', childOnly, values))
      assert.equal(refused.status, 422)
      assert.deepEqual(
        refused.messages.map((entry) => [entry.field, entry.rule]),
        [[field, 'reference']]
      )
    }
    // A site out of the writer's scope is refused like a hidden one.
    const outOfScope = await siteIn(3)
    const far = await fieldFailure(service.save('scope_visits', writer, { siteId: outOfScope.id }))
    assert.deepEqual(
      far.messages.map((entry) => entry.field),
      ['siteId']
    )
  })

  test('an unchanged deciding parent keeps the unit; a newly deciding one is checked', async ({
    assert,
  }) => {
    const site = await siteIn(2)
    const area = await areaIn(2)
    const visit = await service.save('scope_visits', admin, { siteId: site.id, areaId: area.id })
    // The same site, hidden from the writer: the record keeps its unit (#130).
    const kept = await service.save('scope_visits', childOnly, { note: 'kept' }, Number(visit.id))
    assert.equal(kept.orgUnitId, 2)
    // Clearing the site makes the stored area decide, so it is checked even though unchanged.
    const cleared = await fieldFailure(
      service.save('scope_visits', childOnly, { siteId: null }, Number(visit.id))
    )
    assert.deepEqual(
      cleared.messages.map((entry) => [entry.field, entry.rule]),
      [['areaId', 'reference']]
    )
    assert.equal(await stored(visit.id), 2)
  })

  test('an update that clears the site moves the record to the area unit', async ({ assert }) => {
    const site = await siteIn(4)
    const area = await areaIn(3)
    const visit = await service.save('scope_visits', admin, { siteId: site.id, areaId: area.id })
    assert.equal(visit.orgUnitId, 4)
    const moved = await service.save('scope_visits', admin, { siteId: null }, Number(visit.id))
    assert.equal(moved.orgUnitId, 3)
    assert.equal(await stored(visit.id), 3)
    // Clearing the area too places it at the root.
    const root = await service.save('scope_visits', admin, { areaId: null }, Number(visit.id))
    assert.equal(root.orgUnitId, 1)
  })

  test('a beforeSave that changes a parent moves the unit', async ({ assert }) => {
    const site = await siteIn(4)
    const area = await areaIn(3)
    const visit = await service.save('scope_visits', admin, {
      siteId: site.id,
      areaId: area.id,
      note: 'area only',
    })
    assert.isNull(visit.siteId)
    assert.equal(visit.orgUnitId, 3)
  })

  test('rehome moves only the records whose deciding parent moved', async ({ assert }) => {
    const site = await siteIn(2)
    const otherSite = await siteIn(2)
    const area = await areaIn(3)
    const bySite = await service.save('scope_visits', admin, { siteId: site.id })
    const byArea = await service.save('scope_visits', admin, { areaId: area.id })
    const both = await service.save('scope_visits', admin, { siteId: site.id, areaId: area.id })
    const otherBoth = await service.save('scope_visits', admin, {
      siteId: otherSite.id,
      areaId: area.id,
    })
    const call = await service.save('scope_calls', admin, { areaId: area.id })
    // The area moves: only the records it decides follow, here and in calls.
    await service.save('scope_areas', admin, { orgUnitId: 4 }, Number(area.id))
    const areaMoved = await service.rehome('scope_areas', Number(area.id), {
      actorId: admin.id,
      reason: 'area moved',
    })
    assert.equal(areaMoved, 2)
    assert.equal(await stored(byArea.id), 4)
    assert.equal(await stored(call.id, 'scope_calls'), 4)
    assert.equal(await stored(bySite.id), 2)
    assert.equal(await stored(both.id), 2)
    assert.equal(await stored(otherBoth.id), 2)
    // The site moves: its records follow, whether or not they also name the area.
    await service.save('scope_sites', admin, { orgUnitId: 3 }, Number(site.id))
    const siteMoved = await service.rehome('scope_sites', Number(site.id), { actorId: admin.id })
    assert.equal(siteMoved, 2)
    assert.equal(await stored(bySite.id), 3)
    assert.equal(await stored(both.id), 3)
    assert.equal(await stored(otherBoth.id), 2)
    assert.equal(
      await service.rehome('scope_sites', Number(site.id), { actorId: admin.id }),
      0,
      'rehome is idempotent'
    )
  })

  test('boot refuses malformed optional parents', ({ assert }) => {
    const define = (scope: unknown, fields: object = visitFields, extra: object = {}) =>
      defineResource({
        ...visitBase,
        name: 'bad_visits',
        fields: fields as typeof visitFields,
        scope: scope as { from: string },
        ...extra,
      })
    assert.throws(() => define({ from: 'siteId', or: ['note'] }), /scope.or must name belongsTo/)
    assert.throws(() => define({ from: 'siteId', or: ['missing'] }), /scope.or must name belongsTo/)
    assert.throws(() => define({ from: 'siteId', or: ['siteId'] }), /repeats the parent siteId/)
    assert.throws(
      () => define({ from: 'siteId', or: ['areaId', 'areaId'] }),
      /repeats the parent areaId/
    )
    assert.throws(() => define({ from: 'siteId', or: [] }), /scope.or must list one or more/)
    assert.throws(
      () => define({ from: 'siteId', fallback: 'nearest' }),
      /scope.fallback must be 'root'/
    )
    assert.throws(
      () => define({ from: 'note', fallback: 'root' }),
      /scope.from must name a belongsTo/
    )
    // An optional from needs or or fallback; the old message stays for the old declaration.
    assert.throws(() => define({ from: 'siteId' }), /scope.from must name a required belongsTo/)
    assert.doesNotThrow(() => define({ from: 'siteId', fallback: 'root' }))
    assert.doesNotThrow(() => define({ from: 'siteId', or: ['areaId'] }))
    // A unit profile takes its unit directly.
    for (const scope of [
      { from: 'siteId', or: ['areaId'] },
      { from: 'siteId', fallback: 'root' },
    ])
      assert.throws(
        () =>
          define(
            scope,
            { ...visitFields, tradeName: { type: 'string', label: label('الاسم') } },
            {
              orgUnitProfile: {},
            }
          ),
        /orgUnitProfile takes its unit directly/
      )
    // Every parent resource is scoped.
    const regions = defineResource({
      name: 'scope_regions',
      label: label('الأقاليم'),
      scoped: false,
      fields: { name: { type: 'string', required: true, label: label('الاسم') } },
      list: ['name'],
      form: ['name'],
      show: ['name'],
      actions: ['view', 'create', 'update', 'delete'],
    })
    const regional = define(
      { from: 'siteId', or: ['regionId'] },
      {
        ...visitFields,
        regionId: { type: 'belongsTo', resource: 'scope_regions', label: label('الإقليم') },
      }
    )
    assert.throws(
      () => new ResourceRegistry().register(modules([sites, areas, regions, regional])),
      /scope.or regionId must reference a scoped resource/
    )
  })

  test('the doctor names every parent a writing role cannot view', ({ assert }) => {
    const finding = diagnoseScopeParentRoles(registry.all(), [
      { name: 'visitor', rules: [{ subject: 'scope_visits', action: ['create'] }] },
      {
        name: 'site viewer',
        rules: [
          { subject: 'scope_visits', action: ['update'] },
          { subject: 'scope_sites', action: 'view' },
        ],
      },
      {
        name: 'complete',
        rules: [
          { subject: 'scope_visits', action: ['create'] },
          { subject: 'scope_sites', action: 'view' },
          { subject: 'scope_areas', action: 'view' },
        ],
      },
    ])
    assert.equal(finding.check, 'roles.scope_parents')
    assert.equal(finding.status, 'warn')
    assert.include(
      finding.message,
      'role "visitor": create/update on scope_visits needs view on scope_sites (scope.from siteId)'
    )
    assert.include(
      finding.message,
      'role "visitor": create/update on scope_visits needs view on scope_areas (scope.or areaId)'
    )
    assert.include(
      finding.message,
      'role "site viewer": create/update on scope_visits needs view on scope_areas (scope.or areaId)'
    )
    assert.notInclude(
      finding.message,
      'role "site viewer": create/update on scope_visits needs view on scope_sites'
    )
    assert.notInclude(finding.message, 'complete')
  })
})
