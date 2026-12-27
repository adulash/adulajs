import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import {
  ActorStore,
  ResourceRegistry,
  ResourceService,
  RolesAdmin,
  SavedViews,
  buildAbility,
  defineResource,
  type Actor,
  type RecordData,
} from '../index.js'
import { createSavedViewAudiencesSchema } from '../src/database/schema.js'
import { admin, db, grantAdministrator, registry, setup } from './helpers.js'
import { failure } from './helpers/failure.js'
import { addUserProfileColumns } from './helpers/actors.js'

/**
 * Shared saved views reach an audience of roles and units (#147, ADR 065). Readers are
 * stored users with stored roles and memberships; their actors carry only `view`.
 */
const reading: Actor['rules'] = [{ subject: 'orders', action: 'view' }]
const readerAt = (id: number, orgPaths: string[]): Actor => ({
  id,
  orgPaths,
  permissionLevel: 0,
  rules: reading,
})
// Users 5..8, by what they hold: clerk at 1.2, auditor at 1.3, clerk at 1.2.4, nothing at 1.2.
const clerk = readerAt(5, ['1.2'])
const auditor = readerAt(6, ['1.3'])
const childClerk = readerAt(7, ['1.2.4'])
const plain = readerAt(8, ['1.2'])
/** User 9 in unit B (1.3) only, who may share orders. */
const narrowAuthor: Actor = {
  id: 9,
  orgPaths: ['1.3'],
  permissionLevel: 0,
  rules: [{ subject: 'orders', action: ['view', 'share'] }],
}

let roleIds: Record<'admins' | 'clerk' | 'auditor' | 'local' | 'temporary', number>

async function role(name: string) {
  const [row] = await db('roles').insert({ name }).returning('id')
  return Number(row.id)
}

test.group('Saved view audiences', (group) => {
  group.setup(async () => {
    await setup()
    await db('users').insert([5, 6, 7, 8, 9, 10].map((id) => ({ id })))
    roleIds = {
      admins: await role('admins'),
      clerk: await role('clerk'),
      auditor: await role('auditor'),
      local: await role('local'),
      temporary: await role('temporary'),
    }
    // The helper's admin (user 1) authors views and may share them through manage all.
    await db('role_rules').insert({ role_id: roleIds.admins, subject: 'all', action: 'manage' })
    await db('user_roles').insert([
      { user_id: 1, role_id: roleIds.admins },
      { user_id: 5, role_id: roleIds.clerk },
      { user_id: 6, role_id: roleIds.auditor },
      { user_id: 7, role_id: roleIds.clerk, org_unit_id: 4 },
      // Held only at unit A (1.2): outside the narrow author's scope.
      { user_id: 5, role_id: roleIds.local, org_unit_id: 2 },
    ])
    await db('user_org_units').insert([
      { user_id: 5, org_unit_id: 2 },
      { user_id: 6, org_unit_id: 3 },
      { user_id: 7, org_unit_id: 4 },
      { user_id: 8, org_unit_id: 2 },
      { user_id: 9, org_unit_id: 3 },
    ])
  })
  group.each.setup(async () => {
    await db('saved_views').del()
  })

  const views = () => new SavedViews(db, registry)
  const listed = (actor: Actor) => views().list('orders', actor)
  const sees = async (actor: Actor, name: string) => {
    const shown = await listed(actor)
    return shown.some((view) => view.name === name)
  }
  const reach = async (name: string) => {
    const readers = { clerk, auditor, childClerk, plain }
    const reached: string[] = []
    for (const [key, actor] of Object.entries(readers))
      if (await sees(actor, name)) reached.push(key)
    return reached
  }

  test('a shared view without an audience reaches every reader', async ({ assert }) => {
    const saved = await views().save('orders', admin, { name: 'للجميع', query: {}, shared: true })
    assert.isNull(saved.audience)
    assert.deepEqual(await reach('للجميع'), ['clerk', 'auditor', 'childClerk', 'plain'])
  })

  test('a roles-only audience reaches holders of the roles at any assignment', async ({
    assert,
  }) => {
    const saved = await views().save('orders', admin, {
      name: 'للكتبة',
      query: {},
      shared: true,
      audience: { roles: [roleIds.clerk] },
    })
    assert.deepEqual(saved.audience, { roles: [roleIds.clerk], units: null })
    // User 7 holds clerk at unit 1.2.4: a unit assignment counts as holding the role.
    assert.deepEqual(await reach('للكتبة'), ['clerk', 'childClerk'])
    // The author keeps the view and reads its audience back.
    const mine = await listed(admin)
    const own = mine.find((view) => view.name === 'للكتبة')!
    assert.isTrue(own.own)
    assert.deepEqual(own.audience, { roles: [roleIds.clerk], units: null })
    // A colleague's view never carries its audience.
    const theirs = await listed(clerk)
    const seen = theirs.find((view) => view.name === 'للكتبة')!
    assert.notProperty(seen, 'audience')
  })

  test('a units-only audience reaches members of the units and the units below', async ({
    assert,
  }) => {
    await views().save('orders', admin, {
      name: 'للوحدة أ',
      query: {},
      shared: true,
      audience: { units: [2] },
    })
    assert.deepEqual(await reach('للوحدة أ'), ['clerk', 'childClerk', 'plain'])
  })

  test('a role-and-unit audience needs both: a matching role and a matching unit', async ({
    assert,
  }) => {
    await views().save('orders', admin, {
      name: 'كتبة الفرع',
      query: {},
      shared: true,
      audience: { roles: [roleIds.clerk, roleIds.auditor], units: [4] },
    })
    // Clerk (1.2) holds the role but sits above unit 4; plain (1.2) holds no role.
    assert.deepEqual(await reach('كتبة الفرع'), ['childClerk'])
  })

  test('a deleted role or unit narrows the audience and never widens it', async ({ assert }) => {
    await db('user_roles').insert({ user_id: 6, role_id: roleIds.temporary })
    await views().save('orders', admin, {
      name: 'مؤقت',
      query: {},
      shared: true,
      audience: { roles: [roleIds.temporary] },
    })
    assert.deepEqual(await reach('مؤقت'), ['auditor'])
    await db('user_roles').where('role_id', roleIds.temporary).del()
    await new RolesAdmin(db, registry).delete(1, roleIds.temporary)
    // The id stays in the audience and matches nobody: not every reader.
    assert.deepEqual(await reach('مؤقت'), [])
    assert.isTrue(await sees(admin, 'مؤقت'))
    // A unit id that no longer exists matches nobody either.
    await db('saved_views').insert({
      user_id: 1,
      resource: 'orders',
      name: 'وحدة محذوفة',
      query: JSON.stringify({}),
      shared: true,
      audience_units: db.raw('ARRAY[999]::integer[]'),
    })
    assert.deepEqual(await reach('وحدة محذوفة'), [])
  })

  test('re-saving a shared view without an audience keeps the stored one', async ({ assert }) => {
    const save = (audience?: unknown) =>
      views().save('orders', admin, {
        name: 'للكتبة',
        query: {},
        shared: true,
        ...(audience === undefined ? {} : { audience }),
      })
    await save({ roles: [roleIds.clerk] })
    const kept = await save()
    assert.deepEqual(kept.audience, { roles: [roleIds.clerk], units: null })
    assert.deepEqual(await reach('للكتبة'), ['clerk', 'childClerk'])
    // Null or empty lists clear it explicitly.
    const cleared = await save({ roles: [], units: [] })
    assert.isNull(cleared.audience)
    assert.deepEqual(await reach('للكتبة'), ['clerk', 'auditor', 'childClerk', 'plain'])
    await save({ units: [3] })
    const nulled = await save(null)
    assert.isNull(nulled.audience)
    // A private view saved as shared again starts without an audience.
    await views().save('orders', admin, { name: 'للكتبة', query: {} })
    const again = await save()
    assert.isNull(again.audience)
  })

  test('audience options follow the author organization scope', async ({ assert }) => {
    const wide = await views().audienceOptions('orders', admin)
    assert.deepEqual(
      wide.units.map((unit) => unit.id),
      [2, 3, 4, 1]
    )
    assert.includeMembers(
      wide.roles.map((entry) => entry.id),
      [roleIds.admins, roleIds.clerk, roleIds.auditor, roleIds.local]
    )
    const narrow = await views().audienceOptions('orders', narrowAuthor)
    // Unit B only; the roles held deployment-wide (none at unit A or below it).
    assert.deepEqual(narrow.units, [{ id: 3, name: 'B' }])
    assert.sameMembers(
      narrow.roles.map((entry) => entry.id),
      [roleIds.admins, roleIds.clerk, roleIds.auditor]
    )
    // Any other choice is refused and nothing is stored.
    for (const audience of [{ units: [2] }, { roles: [roleIds.local] }, { roles: [424242] }]) {
      const refused = await failure(() =>
        views().save('orders', narrowAuthor, { name: 'خارج', query: {}, shared: true, audience })
      )
      assert.equal(refused.status, 422)
      assert.equal(refused.code, 'E_VIEW_AUDIENCE')
    }
    const malformed = await failure(() =>
      views().save('orders', narrowAuthor, {
        name: 'خارج',
        query: {},
        shared: true,
        audience: { roles: ['1'] },
      })
    )
    assert.equal(malformed.code, 'E_VIEW_AUDIENCE')
    assert.lengthOf(await db('saved_views'), 0)
    // The offered choice is accepted.
    const saved = await views().save('orders', narrowAuthor, {
      name: 'داخل',
      query: {},
      shared: true,
      audience: { units: [3], roles: [roleIds.auditor] },
    })
    assert.deepEqual(saved.audience, { roles: [roleIds.auditor], units: [3] })
    // A private view keeps no audience.
    const kept = await views().save('orders', narrowAuthor, {
      name: 'خاص',
      query: {},
      audience: { units: [3] },
    })
    assert.isNull(kept.audience)
    const row = await db('saved_views').where('name', 'خاص').first()
    assert.isNull(row.audience_units)
  })

  test('sharing takes the share action, and describe tells the list', async ({ assert }) => {
    const editor: Actor = {
      ...narrowAuthor,
      rules: [{ subject: 'orders', action: ['view', 'update'] }],
    }
    const refused = await failure(() =>
      views().save('orders', editor, { name: 'للجميع', query: {}, shared: true })
    )
    assert.equal(refused.status, 403)
    assert.equal(refused.code, 'E_FORBIDDEN')
    const options = await failure(() => views().audienceOptions('orders', editor))
    assert.equal(options.status, 403)
    assert.lengthOf(await db('saved_views'), 0)
    const service = new ResourceService(db, registry)
    assert.isFalse(service.describe('orders', editor).canShareViews)
    assert.isTrue(service.describe('orders', narrowAuthor).canShareViews)
    assert.isTrue(service.describe('orders', admin).canShareViews)
    // A share denial wins over manage.
    const denied: Actor = {
      ...admin,
      rules: [
        { subject: 'all', action: 'manage' },
        { subject: 'orders', action: 'share', inverted: true },
      ],
    }
    assert.isFalse(service.describe('orders', denied).canShareViews)
  })

  test("a colleague's view is listed only while its author still holds share", async ({
    assert,
  }) => {
    // User 10 shares through a stored role that grants share, then loses it.
    const sharer = await role('sharer')
    await db('role_rules').insert({ role_id: sharer, subject: 'orders', action: 'view' })
    const [grant] = await db('role_rules')
      .insert({ role_id: sharer, subject: 'orders', action: 'share' })
      .returning('id')
    await db('user_roles').insert({ user_id: 10, role_id: sharer })
    const author = await new ActorStore(db, registry).load(10)
    await views().save('orders', author, { name: 'من الزميل', query: {}, shared: true })
    assert.isTrue(await sees(plain, 'من الزميل'))
    // `update` alone no longer publishes it.
    await db('role_rules').where('id', grant.id).update({ action: 'update' })
    assert.isFalse(await sees(plain, 'من الزميل'))
  })
})

const validator = { validate: async (data: unknown) => data as RecordData }
const fields = {
  title: { type: 'string', label: { ar: 'العنوان', en: 'Title' }, sortable: true },
} as const
const resourceWith = (name: string, features?: string[]) =>
  defineResource({
    name,
    label: { ar: name, en: name },
    model: BaseModel,
    scoped: false,
    fields,
    list: ['title'],
    form: ['title'],
    show: ['title'],
    actions: ['view', 'create', 'update'],
    ...(features ? { features } : {}),
    validator,
  } as never)
const matrixRegistry = new ResourceRegistry().register([
  {
    name: 'sv',
    label: { ar: 'عروض' },
    dependsOn: [],
    resources: [resourceWith('sv_open'), resourceWith('sv_bare', ['comments'])],
  },
] as never)

test.group('Saved view audiences: the share action', (group) => {
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await grantAdministrator(1)
  })

  test('the role matrix offers share where saved views are offered', async ({ assert }) => {
    const roles = new RolesAdmin(db, matrixRegistry)
    const matrix = roles.matrix()
    assert.include(matrix.actions, 'share')
    const subject = (name: string) => matrix.subjects.find((entry) => entry.name === name)!
    assert.deepEqual(subject('sv_open').actions, ['view', 'create', 'update', 'share', 'manage'])
    assert.notInclude(subject('sv_bare').actions, 'share')
    assert.include(subject('all').actions, 'share')
    assert.notInclude(subject('core.users').actions, 'share')
    const editors = await roles.create(1, { name: 'محررون' })
    const saved = await roles.setRule(1, editors.id, { subject: 'sv_open', action: 'share' })
    assert.equal(saved.action, 'share')
    await roles.setRule(1, editors.id, { subject: 'all', action: 'share', inverted: true })
    const refused = async (input: Parameters<RolesAdmin['setRule']>[2]) => {
      const error = await failure(() => roles.setRule(1, editors.id, input))
      return error.code
    }
    assert.equal(await refused({ subject: 'sv_bare', action: 'share' }), 'E_RULE_ACTION')
    assert.equal(await refused({ subject: 'core.users', action: 'share' }), 'E_RULE_ACTION')
    assert.equal(
      await refused({ subject: 'sv_open', action: 'share', fields: ['title'] }),
      'E_RULE_FIELDS'
    )
    // Sharing is checked on the resource, never on a record: conditions would mean nothing.
    for (const inverted of [false, true])
      assert.equal(
        await refused({
          subject: 'sv_open',
          action: 'share',
          inverted,
          conditions: { title: 'x' },
        }),
        'E_RULE_CONDITIONS'
      )
    // Module default roles are validated the same way.
    const result = await roles.ensureDefaults(1, [
      { key: 'sv_sharer', name: 'ناشر', rules: [{ subject: 'sv_open', action: 'share' }] },
    ])
    assert.deepEqual(result.created, ['sv_sharer'])
    await assert.rejects(
      () =>
        roles.ensureDefaults(1, [
          { key: 'sv_bad', name: 'خطأ', rules: [{ subject: 'sv_bare', action: 'share' }] },
        ]),
      /sv_bad/
    )
  })
})

/** A JSON null stored in a jsonb column (`'null'::jsonb`), not an SQL NULL. */
const JSON_NULL = 'json-null'
const stored = (value: unknown) =>
  value === JSON_NULL ? db.raw("'null'::jsonb") : JSON.stringify(value)
const roleUnitRules = [
  { subject: 'orders', action: 'update', conditions: { orgUnitId: '$role.unit' } },
  { subject: 'orders', action: 'update', conditions: { status: 'open' } },
]

test.group('Saved view audiences: the upgrade backfill', (group) => {
  group.setup(async () => {
    await setup()
  })

  test('the migration keeps exactly who may share, in allow and deny cases', async ({ assert }) => {
    // Back to the schema before the migration: no audience columns, no share rules.
    await db.raw('ALTER TABLE saved_views DROP COLUMN audience_roles, DROP COLUMN audience_units')
    const roles: Record<string, number> = {}
    const rules: Record<string, Record<string, unknown>[]> = {
      // Plain update on the resource.
      updater: [{ subject: 'orders', action: 'update' }],
      // Update limited to some records and fields still shared before.
      conditional: [{ subject: 'orders', action: 'update', conditions: { status: 'open' } }],
      fieldLimited: [{ subject: 'orders', action: 'update', fields: ['status'] }],
      manager: [{ subject: 'orders', action: 'manage' }],
      everywhere: [{ subject: 'all', action: 'update' }],
      // An unconditional update denial over a wide grant: could not share orders.
      deniedOrders: [
        { subject: 'all', action: 'update' },
        { subject: 'orders', action: 'update', inverted: true },
      ],
      // A conditional or field denial never refused sharing.
      partlyDenied: [
        { subject: 'orders', action: 'update' },
        { subject: 'orders', action: 'update', inverted: true, conditions: { status: 'closed' } },
        {
          subject: 'orders',
          action: 'update',
          inverted: true,
          fields: ['total'],
        },
      ],
      viewer: [{ subject: 'orders', action: 'view' }],
      // Not resources: never take share.
      structure: [
        { subject: 'core.org_units', action: 'manage' },
        { subject: 'core.users', action: 'manage' },
      ],
      // Assigned at unit A: shares orders there, like it updated them.
      unitUpdater: [{ subject: 'orders', action: 'update' }],
      // A JSON null in conditions or fields is no condition and no field list for ActorStore:
      // these denials refused updating, so they must refuse sharing.
      nullConditionsDenied: [
        { subject: 'all', action: 'update' },
        { subject: 'orders', action: 'update', inverted: true, conditions: JSON_NULL },
      ],
      nullFieldsDenied: [
        { subject: 'all', action: 'update' },
        { subject: 'orders', action: 'update', inverted: true, fields: JSON_NULL },
      ],
      // An allow with a JSON null is unconditional and copied as such.
      nullConditionsAllowed: [{ subject: 'orders', action: 'update', conditions: JSON_NULL }],
      // ActorStore drops a '$role.unit' rule that cannot apply; the second allow still grants
      // update, so its own share copy must exist, deployment-wide and at a unit.
      roleUnitWide: roleUnitRules,
      roleUnitAtUnit: roleUnitRules,
      // Identical sources give one share.
      twice: [
        { subject: 'orders', action: 'update' },
        { subject: 'orders', action: 'manage' },
      ],
    }
    let userId = 40
    const users: Record<string, number> = {}
    for (const [name, list] of Object.entries(rules)) {
      roles[name] = await role(name)
      await db('role_rules').insert(
        list.map((rule) => ({
          role_id: roles[name],
          ...rule,
          ...(rule.conditions ? { conditions: stored(rule.conditions) } : {}),
          ...(rule.fields ? { fields: stored(rule.fields) } : {}),
        }))
      )
      users[name] = userId++
      await db('users').insert({ id: users[name] })
      await db('user_roles').insert({
        user_id: users[name],
        role_id: roles[name],
        ...(['unitUpdater', 'roleUnitAtUnit'].includes(name) ? { org_unit_id: 2 } : {}),
      })
    }
    const store = () => new ActorStore(db, registry)
    const may = async (name: string, action: string) => {
      const actor = await store().load(users[name])
      return buildAbility(actor.rules, registry.all()).can(action, 'orders')
    }
    const before: Record<string, boolean> = {}
    for (const name of Object.keys(rules)) before[name] = await may(name, 'update')

    await createSavedViewAudiencesSchema(db)

    for (const name of Object.keys(rules))
      assert.equal(await may(name, 'share'), before[name], `${name} may share as it updated`)
    assert.deepEqual(before, {
      updater: true,
      conditional: true,
      fieldLimited: true,
      manager: true,
      everywhere: true,
      deniedOrders: false,
      partlyDenied: true,
      viewer: false,
      structure: false,
      unitUpdater: true,
      nullConditionsDenied: false,
      nullFieldsDenied: false,
      nullConditionsAllowed: true,
      roleUnitWide: true,
      roleUnitAtUnit: true,
      twice: true,
    })
    const shares = await db('role_rules')
      .where('action', 'share')
      .orderBy(['role_id', 'inverted'])
      .select('role_id', 'subject', 'conditions', 'fields', 'inverted')
    const of = (name: string) =>
      shares
        .filter((rule) => rule.role_id === roles[name])
        .map((rule) => ({
          subject: rule.subject,
          conditions: rule.conditions,
          fields: rule.fields,
          inverted: rule.inverted,
        }))
    const allow = (subject: string, conditions: unknown = null) => ({
      subject,
      conditions,
      fields: null,
      inverted: false,
    })
    assert.deepEqual(of('updater'), [allow('orders')])
    // The conditions come along; the fields never do.
    assert.deepEqual(of('conditional'), [allow('orders', { status: 'open' })])
    assert.deepEqual(of('fieldLimited'), [allow('orders')])
    assert.deepEqual(of('manager'), [allow('orders')])
    assert.deepEqual(of('everywhere'), [allow('all')])
    assert.deepEqual(of('deniedOrders'), [
      allow('all'),
      { subject: 'orders', conditions: null, fields: null, inverted: true },
    ])
    assert.deepEqual(of('partlyDenied'), [allow('orders')])
    assert.deepEqual(of('viewer'), [])
    assert.deepEqual(of('structure'), [])
    for (const name of ['nullConditionsDenied', 'nullFieldsDenied'])
      assert.deepEqual(of(name), [
        allow('all'),
        { subject: 'orders', conditions: null, fields: null, inverted: true },
      ])
    assert.deepEqual(of('nullConditionsAllowed'), [allow('orders')])
    for (const name of ['roleUnitWide', 'roleUnitAtUnit'])
      assert.sameDeepMembers(of(name), [
        allow('orders', { orgUnitId: '$role.unit' }),
        allow('orders', { status: 'open' }),
      ])
    assert.deepEqual(of('twice'), [allow('orders')])
    // The audience columns are back, null for every existing view.
    const columns = await db('information_schema.columns')
      .where({ table_schema: 'adula_test', table_name: 'saved_views' })
      .whereIn('column_name', ['audience_roles', 'audience_units'])
      .select('column_name', 'data_type', 'is_nullable')
    assert.sameDeepMembers(columns, [
      { column_name: 'audience_roles', data_type: 'ARRAY', is_nullable: 'YES' },
      { column_name: 'audience_units', data_type: 'ARRAY', is_nullable: 'YES' },
    ])
  })
})
