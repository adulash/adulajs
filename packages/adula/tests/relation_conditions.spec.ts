import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import {
  ACTOR_ID,
  ActorStore,
  ResourceRegistry,
  BulkActions,
  ResourceService,
  RolesAdmin,
  accessibleBy,
  buildAbility,
  canRecord,
  conditionSql,
  createResourceTable,
  defineBulkActions,
  defineResource,
  loadRelated,
} from '../index.js'
import type { Actor, RecordData, Rule } from '../index.js'
import { fromRow } from '../src/admin/contracts.js'
import { db, setup } from './helpers.js'
import { failure } from './helpers/failure.js'
import { addUserProfileColumns, seedActor } from './helpers/actors.js'

/** A care plan owned by one clinician; its facility is plain text. */
const plan = defineResource({
  name: 'care_plans',
  label: { ar: 'الخطط', en: 'Plans' },
  model: BaseModel,
  scoped: true,
  fields: {
    title: { type: 'string', required: true, label: { ar: 'العنوان', en: 'Title' } },
    clinician: { type: 'user', label: { ar: 'الطبيب', en: 'Clinician' } },
    facility: { type: 'string', label: { ar: 'المنشأة', en: 'Facility' } },
    visits: { type: 'integer', label: { ar: 'الزيارات', en: 'Visits' } },
  },
  list: ['title', 'clinician', 'facility', 'visits'],
  form: ['title', 'clinician', 'facility', 'visits'],
  show: ['title', 'clinician', 'facility', 'visits'],
  actions: ['view', 'create', 'update', 'delete'],
  validator: { validate: async (data) => data as RecordData },
})
/** The plan a session's beforeSave hook relinks it to when its notes say 'relink'. */
let relinkTo: number | null = null
/** A session of a plan; the link column is named apart from the field key. */
const session = defineResource({
  name: 'plan_sessions',
  label: { ar: 'الجلسات', en: 'Sessions' },
  model: BaseModel,
  scoped: true,
  fields: {
    notes: { type: 'string', label: { ar: 'الملاحظات', en: 'Notes' } },
    plan: {
      type: 'belongsTo',
      resource: 'care_plans',
      column: 'care_plan_ref',
      label: { ar: 'الخطة', en: 'Plan' },
    },
  },
  list: ['notes', 'plan'],
  form: ['notes', 'plan'],
  show: ['notes', 'plan'],
  actions: ['view', 'create', 'update', 'delete'],
  validator: { validate: async (data) => data as RecordData },
  hooks: {
    beforeSave: async (record) => {
      if (record.notes === 'relink' && relinkTo !== null) record.plan = relinkTo
    },
  },
})
const care = (defaultRoles: unknown[] = []) => [
  {
    name: 'care',
    label: { ar: 'الرعاية', en: 'Care' },
    dependsOn: [],
    resources: [plan, session],
    defaultRoles,
  },
]
const registry = new ResourceRegistry().register(care() as never)
const lookup = (name: string) => (registry.has(name) ? registry.get(name) : undefined)

/** Every live session id, in SQL (accessibleBy) and in CASL (canRecord) for one actor. */
async function decisions(actor: Actor, action = 'view') {
  const ability = buildAbility(actor.rules, registry.all())
  const visible: unknown[] = await accessibleBy(
    db('plan_sessions as r').whereNull('r.deleted_at'),
    ability,
    actor,
    action,
    session
  ).pluck('r.id')
  const sql = visible.map(Number).sort((a, b) => a - b)
  const rows = await db('plan_sessions as r')
    .join('org_units as ou', 'ou.id', 'r.org_unit_id')
    .whereNull('r.deleted_at')
    .select('r.*', 'ou.path as org_path')
  const records = await loadRelated(
    db,
    session,
    rows.map((row: RecordData) => fromRow(row, session)),
    ability
  )
  const casl = records
    .filter((record) => canRecord(ability, actor, session, action, record))
    .map((record) => Number(record.id))
    .sort((a, b) => a - b)
  return { sql, casl }
}

test.group('Role conditions across one belongsTo level', (group) => {
  const ids: Record<string, number> = {}
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor({ id: 3 }, { email: 'other@example.test', fullName: 'طبيب آخر' })
    await seedActor({ id: 2 }, { fullName: 'الطبيب' })
    for (const resource of registry.all()) await createResourceTable(db, resource)
    const base = { org_unit_id: 2, created_by: 1, updated_by: 1 }
    const plans: [string, Record<string, unknown>][] = [
      ['mine', { title: 'خطتي', clinician: 2, facility: 'KHN', visits: 3 }],
      ['theirs', { title: 'خطة زميل', clinician: 3, facility: 'RYD', visits: 9 }],
      ['unassigned', { title: 'بلا طبيب', clinician: null, facility: null, visits: null }],
      ['deleted', { title: 'محذوفة', clinician: 2, facility: 'KHN', visits: 1 }],
    ]
    for (const [key, values] of plans) {
      const [row] = await db('care_plans')
        .insert({ ...base, ...values })
        .returning('id')
      ids[key] = Number(row.id)
    }
    await db('care_plans').where('id', ids.deleted).update({ deleted_at: db.fn.now() })
    for (const [key, planId] of [
      ['s_mine', ids.mine],
      ['s_theirs', ids.theirs],
      ['s_unassigned', ids.unassigned],
      ['s_deleted', ids.deleted],
      ['s_none', null],
    ] as const) {
      const [row] = await db('plan_sessions')
        .insert({ ...base, notes: key, care_plan_ref: planId })
        .returning('id')
      ids[key] = Number(row.id)
    }
  })

  test('SQL (EXISTS) and CASL agree for every operator, null and soft delete', async ({
    assert,
  }) => {
    const actor = (rules: Rule[]): Actor => ({ id: 2, orgPaths: ['1'], permissionLevel: 0, rules })
    const cases: Record<string, unknown>[] = [
      { 'plan.clinician': 2 },
      { 'plan.clinician': { $ne: 2 } },
      { 'plan.clinician': null },
      { 'plan.clinician': { $ne: null } },
      { 'plan.clinician': { $in: [2, 3] } },
      { 'plan.clinician': { $in: [null, 3] } },
      { 'plan.clinician': { $in: [] } },
      { 'plan.facility': 'KHN' },
      { 'plan.facility': { $like: 'K%' } },
      { 'plan.facility': { $lt: 'L' } },
      { 'plan.facility': { $gt: 'L' } },
      { 'plan.visits': { $gt: 2 } },
      { 'plan.id': ids.theirs },
      { 'plan.createdBy': 1 },
      { 'plan.orgUnitId': 2 },
      { 'plan.clinician': 2, 'notes': 's_mine' },
      { 'plan.clinician': 2, 'plan.facility': 'RYD' },
    ]
    for (const conditions of cases) {
      const allow = await decisions(
        actor([{ subject: 'plan_sessions', action: 'view', conditions: conditions as never }])
      )
      assert.deepEqual(allow.casl, allow.sql, `allow ${JSON.stringify(conditions)}`)
    }
    // Allow rules beside an inverted own-field rule keep parity too.
    const mixed = await decisions(
      actor([
        { subject: 'plan_sessions', action: 'view', conditions: { 'plan.clinician': 2 } },
        { subject: 'plan_sessions', action: 'view', conditions: { 'plan.facility': 'RYD' } },
        {
          subject: 'plan_sessions',
          action: 'view',
          conditions: { notes: 's_theirs' },
          inverted: true,
        },
      ])
    )
    assert.deepEqual(mixed.casl, mixed.sql)
    assert.deepEqual(mixed.sql, [ids.s_mine])
    // A denial on a relation would lift itself when the link is empty or deleted: refused.
    assert.throws(
      () =>
        buildAbility([
          {
            subject: 'plan_sessions',
            action: 'view',
            conditions: { 'plan.clinician': 3 },
            inverted: true,
          },
        ]),
      /Inverted rules cannot use relation conditions/
    )
    // EXISTS semantics: a missing or soft-deleted plan matches no predicate, not even $ne.
    const mine = await decisions(
      actor([{ subject: 'plan_sessions', action: 'view', conditions: { 'plan.clinician': 2 } }])
    )
    assert.deepEqual(mine.sql, [ids.s_mine])
    const other = await decisions(
      actor([
        { subject: 'plan_sessions', action: 'view', conditions: { 'plan.clinician': { $ne: 2 } } },
      ])
    )
    assert.deepEqual(other.sql, [ids.s_theirs, ids.s_unassigned])
  })

  test('a role on "plan.clinician = current user" governs lists, reads and writes', async ({
    assert,
  }) => {
    const roles = new RolesAdmin(db, registry)
    const role = await roles.create(1, { name: 'طبيب الخطة' })
    for (const action of ['view', 'create', 'update'])
      await roles.setRule(1, role.id, {
        subject: 'plan_sessions',
        action,
        conditions: { 'plan.clinician': ACTOR_ID },
      })
    await roles.setRule(1, role.id, { subject: 'care_plans', action: 'view' })
    await db('user_roles').insert({ user_id: 2, role_id: role.id })
    await db('user_org_units').insert({ user_id: 2, org_unit_id: 2 })
    const store = new ActorStore(db, registry)
    const clinician = await store.load(2)
    assert.deepEqual(clinician.rules.find((rule) => rule.subject === 'plan_sessions')?.conditions, {
      'plan.clinician': 2,
    })
    const service = new ResourceService(db, registry)
    const page = await service.list('plan_sessions', clinician)
    assert.deepEqual(
      page.data.map((row) => Number(row.id)),
      [ids.s_mine]
    )
    assert.isTrue(page.permissions[String(ids.s_mine)].update)
    const shown = await service.show('plan_sessions', Number(ids.s_mine), clinician)
    assert.equal(shown.data.notes, 's_mine')
    const hidden = await failure(() =>
      service.show('plan_sessions', Number(ids.s_theirs), clinician)
    )
    assert.equal(hidden.status, 403)
    // Create: only sessions of the clinician's own plans.
    const created = await service.save('plan_sessions', clinician, {
      notes: 'جلسة جديدة',
      plan: ids.mine,
      orgUnitId: 2,
    })
    assert.equal(created.plan, ids.mine)
    const refused = await failure(() =>
      service.save('plan_sessions', clinician, { notes: 'لا', plan: ids.theirs, orgUnitId: 2 })
    )
    assert.equal(refused.status, 403)
    // Update: moving a session to a colleague's plan is refused on the new state.
    const moved = await failure(() =>
      service.save('plan_sessions', clinician, { plan: ids.theirs }, Number(created.id))
    )
    assert.equal(moved.status, 403)
    const edited = await service.save(
      'plan_sessions',
      clinician,
      { notes: 'معدلة' },
      Number(created.id)
    )
    assert.equal(edited.notes, 'معدلة')
    // Reassigning the plan changes access at once, with no copied field to update.
    await db('care_plans').where('id', ids.mine).update({ clinician: 3 })
    try {
      const after = await service.list('plan_sessions', await store.load(2))
      assert.deepEqual(after.data, [])
    } finally {
      await db('care_plans').where('id', ids.mine).update({ clinician: 2 })
      await db('plan_sessions').where('id', Number(created.id)).del()
    }
  })

  test('the role matrix offers relation fields and refuses every other path', async ({
    assert,
  }) => {
    const roles = new RolesAdmin(db, registry)
    const role = await roles.create(1, { name: 'مسارات' })
    const matrix = roles.matrix().subjects.find((entry) => entry.name === 'plan_sessions')!
    const offered = matrix.conditionFields.find((field) => field.key === 'plan.clinician')
    assert.deepEqual(offered?.label, { ar: 'الخطة › الطبيب', en: 'Plan › Clinician' })
    assert.isTrue(offered?.actor)
    assert.notExists(matrix.conditionFields.find((field) => field.key === 'plan.facility')?.actor)
    const reject = async (conditions: Record<string, unknown>) => {
      const error = await failure(() =>
        roles.setRule(1, role.id, {
          subject: 'plan_sessions',
          action: 'view',
          conditions: conditions as never,
        })
      )
      return error.code
    }
    for (const conditions of [
      { 'plan.clinician.id': 2 },
      { 'notes.id': 2 },
      { 'plan.unknown': 2 },
      { 'plan.orgPath': '1' },
      { 'plan.docStatus': 0 },
      { 'plan.facility': ACTOR_ID },
      { 'plan.clinician': { $lt: ACTOR_ID } },
      { 'plan.clinician': 'two' },
      { '.clinician': 2 },
      { 'plan.': 2 },
    ])
      assert.equal(await reject(conditions), 'E_RULE_CONDITIONS', JSON.stringify(conditions))
    const inverted = await failure(() =>
      roles.setRule(1, role.id, {
        subject: 'plan_sessions',
        action: 'view',
        inverted: true,
        conditions: { 'plan.clinician': 3 },
      })
    )
    assert.equal(inverted.code, 'E_RULE_CONDITIONS')
    const kept = await roles.setRule(1, role.id, {
      subject: 'plan_sessions',
      action: 'view',
      conditions: { 'plan.facility': { $in: ['KHN', 'RYD'] } },
    })
    assert.deepEqual(kept.conditions, { 'plan.facility': { $in: ['KHN', 'RYD'] } })
  })

  test('relation conditions fail closed outside a resolved, loaded relation', async ({
    assert,
  }) => {
    // A module shipping an invalid path is refused when the registry is built.
    const ship = (conditions: Record<string, unknown>) => () =>
      new ResourceRegistry().register(
        care([
          {
            key: 'clinician',
            name: 'طبيب',
            rules: [{ subject: 'plan_sessions', action: 'view', conditions }],
          },
        ]) as never
      )
    assert.throws(ship({ 'plan.clinician.id': 2 }), /one belongsTo level/)
    assert.throws(ship({ 'notes.clinician': 2 }), /not a belongsTo field/)
    assert.throws(ship({ 'plan.missing': 2 }), /Unknown condition field/)
    assert.throws(ship({ 'plan.facility': ACTOR_ID }), /\$actor\.id/)
    assert.throws(ship({ 'plan.constructor': 2 }), /Unknown condition field/)
    assert.doesNotThrow(ship({ 'plan.clinician': ACTOR_ID }))
    // SQL without a way to resolve the target refuses instead of guessing.
    assert.throws(() => conditionSql({ 'plan.clinician': 2 }, session), /not supported here/)
    assert.match(
      conditionSql({ 'plan.clinician': 2 }, session, lookup).text,
      /^EXISTS \(SELECT 1 FROM \?\? WHERE adula_related\.id = \?\? AND adula_related\.deleted_at IS NULL AND/
    )
    // CASL never answers from a record whose related record was not loaded, or is stale.
    const actor: Actor = {
      id: 2,
      orgPaths: ['1'],
      permissionLevel: 0,
      rules: [{ subject: 'plan_sessions', action: 'view', conditions: { 'plan.clinician': 2 } }],
    }
    const ability = buildAbility(actor.rules, registry.all())
    const raw = { id: ids.s_mine, plan: ids.mine, orgPath: '1.2' }
    assert.throws(() => canRecord(ability, actor, session, 'view', { ...raw }), /loadRelated/)
    const [loaded] = await loadRelated(db, session, [{ ...raw }], ability)
    assert.isTrue(canRecord(ability, actor, session, 'view', loaded))
    assert.throws(
      () => canRecord(ability, actor, session, 'view', { ...loaded, plan: ids.theirs }),
      /loadRelated/
    )
    // Without a link there is no related record: no match, nothing to load.
    assert.isFalse(canRecord(ability, actor, session, 'view', { ...raw, plan: null }))
    // An ability built without the definitions cannot resolve the relation.
    await assert.rejects(
      () => loadRelated(db, session, [{ ...raw }], buildAbility(actor.rules)),
      /cannot be resolved/
    )
  })

  test('bulk actions, export and hooks follow the linked record', async ({ assert }) => {
    const roles = new RolesAdmin(db, registry)
    const role = await roles.create(1, { name: 'طبيب الجلسات' })
    for (const action of ['view', 'create', 'update'])
      await roles.setRule(1, role.id, {
        subject: 'plan_sessions',
        action,
        conditions: { 'plan.clinician': ACTOR_ID },
      })
    await roles.setRule(1, role.id, { subject: 'care_plans', action: 'view' })
    await seedActor({ id: 4 }, { email: 'bulk@example.test', fullName: 'طبيب الجلسات' })
    await db('user_roles').insert({ user_id: 4, role_id: role.id })
    await db('user_org_units').insert({ user_id: 4, org_unit_id: 2 })
    await db('care_plans').where('id', ids.mine).update({ clinician: 4 })
    const service = new ResourceService(db, registry)
    try {
      const clinician = await new ActorStore(db, registry).load(4)
      const own = await service.save('plan_sessions', clinician, {
        notes: 'جلسة الطبيب',
        plan: ids.mine,
        orgUnitId: 2,
      })
      // Bulk: a value that relinks to another clinician's plan is refused on the new state.
      const bulk = new BulkActions(registry, service, [
        defineBulkActions('plan_sessions', [
          { key: 'move', label: { ar: 'نقل' }, values: { plan: ids.theirs } },
          { key: 'note', label: { ar: 'ملاحظة' }, values: { notes: 'جماعي' } },
        ]),
      ])
      const moved = await bulk.run('plan_sessions', clinician, {
        action: 'move',
        ids: [Number(own.id), ids.s_theirs],
      })
      assert.deepEqual(moved.succeeded, [])
      assert.sameMembers(
        moved.failed.map((failed) => failed.id),
        [Number(own.id), ids.s_theirs]
      )
      const noted = await bulk.run('plan_sessions', clinician, {
        action: 'note',
        ids: [Number(own.id), ids.s_theirs],
      })
      assert.deepEqual(noted.succeeded, [Number(own.id)])
      assert.deepEqual(
        noted.failed.map((failed) => failed.id),
        [ids.s_theirs]
      )
      // Export: the filtered set is the SQL set, the sessions of the plan now assigned to 4.
      const exported = await service.export('plan_sessions', clinician)
      assert.include(exported.content, 'جماعي')
      assert.include(exported.content, 's_mine')
      for (const other of ['s_theirs', 's_unassigned', 's_deleted', 's_none'])
        assert.notInclude(exported.content, other)
      // A hook that relinks the record is checked against the plan it chose.
      relinkTo = ids.theirs
      const relinked = await failure(() =>
        service.save('plan_sessions', clinician, { notes: 'relink' }, Number(own.id))
      )
      assert.equal(relinked.status, 403)
      const stored = await db('plan_sessions').where('id', Number(own.id)).first()
      assert.equal(Number(stored.care_plan_ref), ids.mine)
      await db('plan_sessions').where('id', Number(own.id)).del()
    } finally {
      relinkTo = null
      await db('care_plans').where('id', ids.mine).update({ clinician: 2 })
    }
  })

  test('a stored path whose target field was removed fails closed in CASL too', async ({
    assert,
  }) => {
    // The same module after an upgrade that dropped care_plans.facility.
    const trimmed = defineResource({
      name: 'care_plans',
      label: { ar: 'الخطط', en: 'Plans' },
      model: BaseModel,
      scoped: true,
      fields: {
        title: { type: 'string', required: true, label: { ar: 'العنوان', en: 'Title' } },
        clinician: { type: 'user', label: { ar: 'الطبيب', en: 'Clinician' } },
        visits: { type: 'integer', label: { ar: 'الزيارات', en: 'Visits' } },
      },
      list: ['title', 'clinician', 'visits'],
      form: ['title', 'clinician', 'visits'],
      show: ['title', 'clinician', 'visits'],
      actions: ['view', 'create', 'update', 'delete'],
      validator: { validate: async (data) => data as RecordData },
    })
    const upgraded = new ResourceRegistry().register([
      {
        name: 'care',
        label: { ar: 'الرعاية', en: 'Care' },
        dependsOn: [],
        resources: [trimmed, session],
      },
    ] as never)
    // Saved through RolesAdmin before the upgrade: { 'plan.facility': null }.
    const role = await new RolesAdmin(db, registry).create(1, { name: 'قبل الترقية' })
    await new RolesAdmin(db, registry).setRule(1, role.id, {
      subject: 'plan_sessions',
      action: 'view',
      conditions: { 'plan.facility': null },
    })
    await seedActor({ id: 5 }, { email: 'stale@example.test', fullName: 'دور قديم' })
    await db('user_roles').insert({ user_id: 5, role_id: role.id })
    await db('user_org_units').insert({ user_id: 5, org_unit_id: 2 })
    const actor = await new ActorStore(db, upgraded).load(5)
    // With the definitions, the path is refused before any record is answered: otherwise
    // CASL would read the missing field as null and grant every per-record permission.
    assert.throws(() => buildAbility(actor.rules, upgraded.all()), /Unknown condition field/)
    await assert.rejects(
      () => new ResourceService(db, upgraded).list('plan_sessions', actor),
      /Unknown condition field/
    )
    await assert.rejects(
      () => new ResourceService(db, upgraded).show('plan_sessions', ids.s_unassigned, actor),
      /Unknown condition field/
    )
    // Before the upgrade the same rule works.
    const before = await new ResourceService(db, registry).list(
      'plan_sessions',
      await new ActorStore(db, registry).load(5)
    )
    assert.deepEqual(
      before.data.map((row) => Number(row.id)),
      [ids.s_unassigned]
    )
  })
})
