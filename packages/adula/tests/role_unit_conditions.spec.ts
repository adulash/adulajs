import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import {
  ActorStore,
  ROLE_UNIT,
  ResourceRegistry,
  ResourceService,
  RolesAdmin,
  accessibleBy,
  buildAbility,
  canRecord,
  createResourceTable,
  defineResource,
  loadRelated,
} from '../index.js'
import type { Actor, RecordData } from '../index.js'
import { fromRow } from '../src/admin/contracts.js'
import { db, setup } from './helpers.js'
import { failure } from './helpers/failure.js'
import { addUserProfileColumns, seedActor } from './helpers/actors.js'

/**
 * ADR 064: '$role.unit' names the unit a role is assigned at, with its descendants. A role
 * assigned at a unit acts on the requests whose member lies in that unit through
 * `{ 'member.unit': '$role.unit' }`, without copying the unit onto the request.
 */
const members = defineResource({
  name: 'ru_members',
  label: { ar: 'الأعضاء', en: 'Members' },
  model: BaseModel,
  scoped: false,
  fields: {
    name: { type: 'string', required: true, label: { ar: 'الاسم', en: 'Name' } },
    unit: { type: 'orgUnit', label: { ar: 'الوحدة', en: 'Unit' } },
  },
  list: ['name', 'unit'],
  form: ['name', 'unit'],
  show: ['name', 'unit'],
  actions: ['view', 'create', 'update'],
  validator: { validate: async (data) => data as RecordData },
})
const requests = defineResource({
  name: 'ru_requests',
  label: { ar: 'الطلبات', en: 'Requests' },
  model: BaseModel,
  scoped: false,
  fields: {
    member: {
      type: 'belongsTo',
      resource: 'ru_members',
      required: true,
      label: { ar: 'العضو', en: 'Member' },
    },
    days: { type: 'integer', label: { ar: 'الأيام', en: 'Days' } },
  },
  list: ['member', 'days'],
  form: ['member', 'days'],
  show: ['member', 'days'],
  actions: ['view', 'create', 'update'],
  validator: { validate: async (data) => data as RecordData },
})
const app = (defaultRoles: unknown[] = []) =>
  [
    {
      name: 'units',
      label: { ar: 'الوحدات', en: 'Units' },
      dependsOn: [],
      resources: [members, requests],
      defaultRoles,
    },
  ] as never
const registry = new ResourceRegistry().register(app())

/** Request ids an actor may act on, in SQL (accessibleBy) and in CASL (canRecord). */
async function decisions(actor: Actor, action = 'view') {
  const ability = buildAbility(actor.rules, registry.all())
  const visible: unknown[] = await accessibleBy(
    db('ru_requests as r').whereNull('r.deleted_at'),
    ability,
    actor,
    action,
    requests
  ).pluck('r.id')
  const sql = visible.map(Number).sort((a, b) => a - b)
  const rows = await db('ru_requests as r').whereNull('r.deleted_at').select('r.*')
  const records = await loadRelated(
    db,
    requests,
    rows.map((row: RecordData) => fromRow(row, requests)),
    ability
  )
  const casl = records
    .filter((record) => canRecord(ability, actor, requests, action, record))
    .map((record) => Number(record.id))
    .sort((a, b) => a - b)
  return { sql, casl }
}

test.group('Role conditions on the role unit ($role.unit)', (group) => {
  const ids: Record<string, number> = {}
  let roleId = 0
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor({ id: 5 }, { email: 'manager@example.test', fullName: 'مدير الوحدة' })
    for (const resource of registry.all()) await createResourceTable(db, resource)
    // Units of the helper tree: 2 (A) with child 4, and the sibling 3 (B).
    for (const [key, unit] of [
      ['inA', 2],
      ['inChild', 4],
      ['inB', 3],
      ['none', null],
    ] as const) {
      const [row] = await db('ru_members')
        .insert({ name: key, unit, created_by: 1, updated_by: 1 })
        .returning('id')
      ids[key] = Number(row.id)
      const [request] = await db('ru_requests')
        .insert({ member: row.id, days: 1, created_by: 1, updated_by: 1 })
        .returning('id')
      ids[`r_${key}`] = Number(request.id)
    }
    const roles = new RolesAdmin(db, registry)
    const role = await roles.create(1, { name: 'مدير الوحدة' })
    roleId = role.id
    for (const action of ['view', 'create', 'update'])
      await roles.setRule(1, roleId, {
        subject: 'ru_requests',
        action,
        conditions: { 'member.unit': ROLE_UNIT },
      })
    await roles.setRule(1, roleId, {
      subject: 'ru_members',
      action: 'view',
      conditions: { unit: { $eq: ROLE_UNIT } },
    })
  })

  test('saving accepts the role unit only on orgUnit fields, alone, in allow rules', async ({
    assert,
  }) => {
    const roles = new RolesAdmin(db, registry)
    for (const [conditions, inverted] of [
      [{ 'member.name': ROLE_UNIT }, false],
      [{ days: ROLE_UNIT }, false],
      [{ 'member.unit': { $ne: ROLE_UNIT } }, false],
      [{ 'member.unit': { $in: [ROLE_UNIT] } }, false],
      [{ 'member.unit': ROLE_UNIT }, true],
    ] as const) {
      const error = await failure(() =>
        roles.setRule(1, roleId, {
          subject: 'ru_requests',
          action: 'update',
          conditions: conditions as never,
          inverted,
        })
      )
      assert.equal(error.status, 422, JSON.stringify(conditions))
      assert.equal(error.code, 'E_RULE_CONDITIONS')
    }
    // Unresolved, the placeholder never reaches CASL or SQL.
    assert.throws(
      () =>
        buildAbility([
          {
            subject: 'ru_requests',
            action: 'view',
            conditions: { 'member.unit': ROLE_UNIT },
          },
        ]),
      /\$role\.unit/
    )
  })

  test('a module role is refused at registration when it misuses the role unit', ({ assert }) => {
    for (const conditions of [{ 'member.name': ROLE_UNIT }, { days: ROLE_UNIT }])
      assert.throws(
        () =>
          new ResourceRegistry().register(
            app([
              {
                key: 'bad',
                name: 'خطأ',
                rules: [{ subject: 'ru_requests', action: 'view', conditions }],
              },
            ])
          ),
        /\$role\.unit needs an orgUnit field/
      )
    assert.throws(
      () =>
        new ResourceRegistry().register(
          app([
            {
              key: 'deny',
              name: 'منع',
              rules: [
                {
                  subject: 'ru_requests',
                  action: 'view',
                  inverted: true,
                  conditions: { 'member.unit': ROLE_UNIT },
                },
              ],
            },
          ])
        ),
      /inverted rules cannot use \$role\.unit/
    )
    new ResourceRegistry().register(
      app([
        {
          key: 'unit_manager',
          name: 'مدير الوحدة',
          rules: [
            {
              subject: 'ru_requests',
              action: 'view',
              conditions: { 'member.unit': ROLE_UNIT },
            },
          ],
        },
      ])
    )
  })

  test('a unit assignment grants the unit and its descendants, in SQL and CASL alike', async ({
    assert,
  }) => {
    await db('user_roles').insert({ user_id: 5, role_id: roleId, org_unit_id: 2 })
    try {
      const manager = await new ActorStore(db, registry).load(5)
      const rule = manager.rules.find(
        (entry) => entry.subject === 'ru_requests' && entry.action === 'view'
      )
      assert.deepEqual(rule?.conditions, { 'member.unit': { $in: [2, 4] } })
      const { sql, casl } = await decisions(manager)
      assert.deepEqual(
        sql,
        [ids.r_inA, ids.r_inChild].sort((a, b) => a - b)
      )
      assert.deepEqual(casl, sql)
      // Own orgUnit field: the members of the unit and of its child unit.
      const service = new ResourceService(db, registry)
      const page = await service.list('ru_members', manager)
      assert.sameMembers(
        page.data.map((row) => Number(row.id)),
        [ids.inA, ids.inChild]
      )
      // Records: another unit's request is refused to read and to create.
      const shown = await service.show('ru_requests', ids.r_inA, manager)
      assert.equal(shown.data.days, 1)
      const hidden = await failure(() => service.show('ru_requests', ids.r_inB, manager))
      assert.equal(hidden.status, 403)
      const created = await service.save('ru_requests', manager, { member: ids.inA, days: 2 })
      assert.equal(created.member, ids.inA)
      // The manager may not view another unit's member, so linking to it is the uniform 422
      // of a missing or unviewable record (#234), before any rule on the request is checked.
      const unseen = await failure(() =>
        service.save('ru_requests', manager, { member: ids.inB, days: 2 })
      )
      assert.equal(unseen.status, 422)
      const relinkUnseen = await failure(() =>
        service.save('ru_requests', manager, { id: created.id, member: ids.inB, days: 2 })
      )
      assert.equal(relinkUnseen.status, 422)
      // With every member visible, the link passes and the role unit itself refuses (403):
      // creating for, and relinking to, another unit's member.
      const roles = new RolesAdmin(db, registry)
      const viewer = await roles.create(1, { name: 'عرض كل الأعضاء' })
      await roles.setRule(1, viewer.id, { subject: 'ru_members', action: 'view' })
      await db('user_roles').insert({ user_id: 5, role_id: viewer.id, org_unit_id: null })
      const seeing = await new ActorStore(db, registry).load(5)
      const refused = await failure(() =>
        service.save('ru_requests', seeing, { member: ids.inB, days: 2 })
      )
      assert.equal(refused.status, 403)
      const relinked = await failure(() =>
        service.save('ru_requests', seeing, { id: created.id, member: ids.inB, days: 2 })
      )
      assert.equal(relinked.status, 403)
    } finally {
      await db('ru_requests').where('days', 2).delete()
      await db('user_roles').where({ user_id: 5 }).delete()
    }
  })

  test('the unit list follows the tree: a new unit under the assignment joins it', async ({
    assert,
  }) => {
    await db('user_roles').insert({ user_id: 5, role_id: roleId, org_unit_id: 3 })
    try {
      const store = new ActorStore(db, registry)
      const before = await store.load(5)
      assert.deepEqual(before.rules.find((entry) => entry.subject === 'ru_requests')?.conditions, {
        'member.unit': { $in: [3] },
      })
      const [added] = await db('org_units')
        .insert({ parent_id: 3, name: 'B child', type: 'unit', path: '1.3.99', id: 99 })
        .returning('id')
      const after = await store.load(5)
      assert.deepEqual(after.rules.find((entry) => entry.subject === 'ru_requests')?.conditions, {
        'member.unit': { $in: [3, Number(added.id)] },
      })
    } finally {
      await db('user_roles').where({ user_id: 5 }).delete()
      await db('org_units').where('id', 99).delete()
    }
  })

  test('a deployment-wide assignment names no unit and grants nothing (fail closed)', async ({
    assert,
  }) => {
    await db('user_roles').insert({ user_id: 5, role_id: roleId, org_unit_id: null })
    try {
      const manager = await new ActorStore(db, registry).load(5)
      assert.isUndefined(manager.rules.find((entry) => entry.subject === 'ru_requests'))
      const { sql, casl } = await decisions(manager)
      assert.deepEqual(sql, [])
      assert.deepEqual(casl, [])
      // A denial stored with the placeholder denies everything rather than nothing.
      await db('role_rules').insert({
        role_id: roleId,
        subject: 'ru_members',
        action: 'update',
        inverted: true,
        conditions: JSON.stringify({ unit: ROLE_UNIT }),
      })
      const denied = await new ActorStore(db, registry).load(5)
      const denial = denied.rules.find((entry) => entry.inverted)
      assert.equal(denial?.subject, 'ru_members')
      assert.isUndefined(denial?.conditions)
    } finally {
      await db('role_rules').where({ role_id: roleId, inverted: true }).delete()
      await db('user_roles').where({ user_id: 5 }).delete()
    }
  })
})
