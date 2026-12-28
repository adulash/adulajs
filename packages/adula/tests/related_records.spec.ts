import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import {
  ACTOR_ID,
  ResourceRegistry,
  ResourceService,
  createResourceTable,
  defineResource,
} from '../index.js'
import type { Actor, RecordData, Rule } from '../index.js'
import { db, setup } from './helpers.js'
import { failure } from './helpers/failure.js'
import { addUserProfileColumns, seedActor } from './helpers/actors.js'

// Units from setup(): 1 root, 1.2 A, 1.3 B, 1.2.4 A's child.
const employee = defineResource({
  name: 'staff_members',
  label: { ar: 'الموظفون', en: 'Employees' },
  model: BaseModel,
  scoped: true,
  fields: {
    name: { type: 'string', required: true, label: { ar: 'الاسم', en: 'Name' } },
    manager: { type: 'user', label: { ar: 'المدير', en: 'Manager' } },
  },
  title: ['name'],
  list: ['name', 'manager'],
  form: ['name', 'manager'],
  show: ['name', 'manager'],
  actions: ['view', 'create', 'update', 'delete'],
  validator: { validate: async (data) => data as RecordData },
})
const leave = defineResource({
  name: 'staff_leaves',
  label: { ar: 'الإجازات', en: 'Leaves' },
  model: BaseModel,
  scoped: true,
  fields: {
    reason: { type: 'string', sortable: true, label: { ar: 'السبب', en: 'Reason' } },
    kind: { type: 'lookup', group: 'staff_leave_kind', label: { ar: 'النوع', en: 'Kind' } },
    employee: {
      type: 'belongsTo',
      resource: 'staff_members',
      column: 'staff_member_ref',
      label: { ar: 'الموظف', en: 'Employee' },
      related: { label: { ar: 'الإجازات', en: 'Leaves' } },
    },
  },
  title: ['reason'],
  // The section is newest first whatever the list's own order.
  defaultSort: { field: 'reason' },
  list: ['reason', 'kind', 'employee'],
  form: ['reason', 'kind', 'employee'],
  show: ['reason', 'kind', 'employee'],
  actions: ['view', 'create', 'update', 'delete'],
  validator: { validate: async (data) => data as RecordData },
})
const modules = (resources: unknown[]) =>
  [{ name: 'staff', label: { ar: 'الموظفون' }, dependsOn: [], resources }] as never
const registry = new ResourceRegistry().register(modules([employee, leave]))
const service = new ResourceService(db, registry)

const actor = (rules: Rule[], orgPaths = ['1.2'], id = 2): Actor => ({
  id,
  orgPaths,
  permissionLevel: 0,
  rules,
})
const viewAll: Rule[] = [
  { subject: 'staff_members', action: 'view' },
  { subject: 'staff_leaves', action: ['view', 'create'] },
]

test.group('Related records in the record dialog (ADR 060)', (group) => {
  const ids: Record<string, number> = {}
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor({ id: 2 }, { fullName: 'مدير أ' })
    await seedActor({ id: 3 }, { email: 'b@example.test', fullName: 'مدير ب' })
    for (const resource of registry.all()) await createResourceTable(db, resource)
    await db('lookups').insert([
      { group: 'staff_leave_kind', key: 'annual', label_ar: 'سنوية', label_en: 'Annual' },
      { group: 'staff_leave_kind', key: 'secret', label_ar: 'سرية', label_en: 'Secret' },
    ])
    const base = { created_by: 1, updated_by: 1 }
    for (const [key, unit, manager] of [
      ['sara', 2, 2],
      ['omar', 2, 3],
      ['hidden', 3, 3],
    ] as const) {
      const [row] = await db('staff_members')
        .insert({ ...base, org_unit_id: unit, name: key, manager })
        .returning('id')
      ids[key] = Number(row.id)
    }
    // Twelve of Sara's leaves in unit A, one in unit B, one deleted, one secret; one of Omar's.
    for (let index = 1; index <= 12; index++) {
      const [row] = await db('staff_leaves')
        .insert({
          ...base,
          org_unit_id: 2,
          reason: `sara-${index}`,
          kind: 'annual',
          staff_member_ref: ids.sara,
        })
        .returning('id')
      ids[`sara-${index}`] = Number(row.id)
    }
    for (const [key, unit, owner, kind, deleted] of [
      ['sara-b', 3, ids.sara, 'annual', false],
      ['sara-deleted', 2, ids.sara, 'annual', true],
      ['sara-secret', 2, ids.sara, 'secret', false],
      ['omar-1', 2, ids.omar, 'annual', false],
    ] as const) {
      const [row] = await db('staff_leaves')
        .insert({
          ...base,
          org_unit_id: unit,
          reason: key,
          kind,
          staff_member_ref: owner,
          deleted_at: deleted ? db.fn.now() : null,
        })
        .returning('id')
      ids[key] = Number(row.id)
    }
  })

  test('the declaration is checked when defined and registered', ({ assert }) => {
    const define =
      (related: unknown, type = 'belongsTo') =>
      () =>
        defineResource({
          ...leave,
          fields: {
            employee: { type, resource: 'staff_members', label: { ar: 'الموظف' }, related },
          },
          list: ['employee'],
          form: ['employee'],
          show: ['employee'],
          title: undefined,
        } as never)
    assert.throws(define({ label: { en: 'Leaves' } }), /Arabic/)
    assert.throws(define({ label: { ar: 'إ' }, limit: 5 }), /related must be \{ label \}/)
    assert.throws(define({ label: { ar: 'إ' } }, 'user'), /only belongsTo fields have related/)
    // The parent already lists these records inline.
    const lines = defineResource({
      ...employee,
      fields: {
        ...employee.fields,
        leaves: {
          type: 'hasMany',
          resource: 'staff_leaves',
          foreignKey: 'employee',
          inline: true,
          label: { ar: 'الإجازات' },
        },
      },
    } as never)
    assert.throws(
      () => new ResourceRegistry().register(modules([lines, leave])),
      /repeats the inline staff_members list/
    )
  })

  test('the section is the dependent list filtered by the record', async ({ assert }) => {
    const reader = actor(viewAll)
    const { relatedRecords } = await service.details('staff_members', ids.sara, reader)
    assert.lengthOf(relatedRecords, 1)
    const [section] = relatedRecords
    assert.include(section, {
      key: 'staff_leaves.employee',
      resource: 'staff_leaves',
      field: 'employee',
      hasMore: true,
      canCreate: true,
    })
    assert.deepEqual(section.label, { ar: 'الإجازات', en: 'Leaves' })
    // Lookup values show by label in the section, as in the list (#286).
    assert.deepEqual(section.lookups, {
      kind: [
        { value: 'annual', label: 'سنوية' },
        { value: 'secret', label: 'سرية' },
      ],
    })
    // Newest first, ten rows: unit B and the deleted leave never appear.
    const full = await service.list('staff_leaves', reader, {
      related: { field: 'employee', id: ids.sara },
      sort: 'id',
      direction: 'desc',
      limit: 100,
    })
    const byDefault = await service.list('staff_leaves', reader, {
      related: { field: 'employee', id: ids.sara },
      limit: 100,
    })
    assert.equal(byDefault.data[0].reason, 'sara-1')
    assert.deepEqual(
      section.rows.map((row) => Number(row.id)),
      full.data.slice(0, 10).map((row) => Number(row.id))
    )
    assert.sameMembers(
      full.data.map((row) => String(row.reason)),
      [...Array.from({ length: 12 }, (_, index) => `sara-${index + 1}`), 'sara-secret']
    )
    assert.equal(section.rows[0]._title, 'sara-secret')
    assert.isTrue(section.permissions[String(section.rows[0].id)].view)
    // The record's own dialog payload carries the same sections.
    const page = await service.record('staff_members', ids.sara, reader)
    assert.deepEqual(page.relatedRecords, relatedRecords)
    assert.exists(page.related)
    // A default sort field the actor may not read does not break the dialog.
    const blindSort = actor([
      ...viewAll,
      { subject: 'staff_leaves', action: 'view', fields: ['reason'], inverted: true },
    ])
    const blindDetails = await service.details('staff_members', ids.sara, blindSort)
    const [hidden] = blindDetails.relatedRecords
    assert.deepEqual(
      hidden.rows.map((row) => Number(row.id)),
      section.rows.map((row) => Number(row.id))
    )
  })

  test('rules, relation conditions and scope narrow the section like the list', async ({
    assert,
  }) => {
    const reasons = async (who: Actor, id = ids.sara) => {
      const { relatedRecords } = await service.details('staff_members', id, who)
      const listed = await service.list('staff_leaves', who, {
        related: { field: 'employee', id },
        sort: 'id',
        direction: 'desc',
        limit: 100,
      })
      const shown = relatedRecords[0]?.rows.map((row) => String(row.reason)) ?? []
      assert.deepEqual(
        shown,
        listed.data.slice(0, 10).map((row) => String(row.reason))
      )
      return listed.data.map((row) => String(row.reason))
    }
    // A plain condition on the dependent.
    assert.deepEqual(
      await reasons(
        actor([
          { subject: 'staff_members', action: 'view' },
          { subject: 'staff_leaves', action: 'view', conditions: { kind: 'secret' } },
        ])
      ),
      ['sara-secret']
    )
    // A relation condition (ADR 059): the leaves of employees the actor manages.
    const managed = actor([
      { subject: 'staff_members', action: 'view' },
      {
        subject: 'staff_leaves',
        action: 'view',
        conditions: { 'employee.manager': 3 },
      },
    ])
    assert.deepEqual(await reasons(managed, ids.sara), [])
    assert.deepEqual(await reasons(managed, ids.omar), ['omar-1'])
    // Scope: a reader of both units also sees Sara's leave filed in unit B.
    assert.include(await reasons(actor(viewAll, ['1'])), 'sara-b')
    assert.notInclude(await reasons(actor(viewAll, ['1.2'])), 'sara-b')
    void ACTOR_ID
  })

  test('the section disappears when the dependent or its link is not readable', async ({
    assert,
  }) => {
    const sections = async (rules: Rule[]) => {
      const details = await service.details('staff_members', ids.sara, actor(rules))
      return details.relatedRecords
    }
    assert.deepEqual(await sections([{ subject: 'staff_members', action: 'view' }]), [])
    assert.deepEqual(
      await sections([
        ...viewAll,
        { subject: 'staff_leaves', action: 'view', fields: ['employee'], inverted: true },
      ]),
      []
    )
    // A conditional field rule on the link decides record by record: counts and the export
    // limit would reveal hidden links, so there is no section and the filter is refused.
    const partial: Rule[] = [
      ...viewAll,
      {
        subject: 'staff_leaves',
        action: 'view',
        fields: ['employee'],
        conditions: { kind: 'secret' },
        inverted: true,
      },
    ]
    assert.deepEqual(await sections(partial), [])
    const refused = await failure(() =>
      service.list('staff_leaves', actor(partial), {
        related: { field: 'employee', id: ids.sara },
        limit: 100,
      })
    )
    assert.equal(refused.status, 403)
    // The export (which counts first) and a `*` pattern are refused alike.
    const exported = await failure(() =>
      service.export('staff_leaves', actor(partial), {
        related: { field: 'employee', id: ids.sara },
      })
    )
    assert.equal(exported.status, 403)
    const pattern: Rule[] = [
      ...viewAll,
      {
        subject: 'staff_leaves',
        action: 'view',
        fields: ['*'],
        conditions: { kind: 'secret' },
        inverted: true,
      },
    ]
    assert.deepEqual(await sections(pattern), [])
    // Without create on the dependent there is no add button.
    const [readOnly] = await sections([
      { subject: 'staff_members', action: 'view' },
      { subject: 'staff_leaves', action: 'view' },
    ])
    assert.isFalse(readOnly.canCreate)
  })

  test('a hidden and a missing linked record get the same 404 and no rows', async ({ assert }) => {
    const related = (id: number, who: Actor) =>
      failure(() =>
        service.list('staff_leaves', who, { related: { field: 'employee', id }, limit: 100 })
      )
    const reader = actor(viewAll)
    const outside = await related(ids.hidden, reader)
    const missing = await related(999999, reader)
    const malformed = await related(Number.NaN, reader)
    // An actor who may not view employees at all learns nothing either.
    const blind = await related(ids.sara, actor([{ subject: 'staff_leaves', action: 'view' }]))
    for (const error of [outside, missing, malformed, blind]) {
      assert.equal(error.status, 404)
      assert.equal(error.code, outside.code)
      assert.equal(error.message, outside.message)
    }
    // The export path authorizes the same way.
    const exported = await failure(() =>
      service.export('staff_leaves', reader, { related: { field: 'employee', id: ids.hidden } })
    )
    assert.equal(exported.status, 404)
    // Only a field declaring related may filter this way.
    const unsupported = await failure(() =>
      service.list('staff_leaves', reader, { related: { field: 'reason', id: ids.sara } })
    )
    assert.equal(unsupported.status, 422)
  })
})
