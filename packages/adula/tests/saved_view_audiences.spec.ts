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
  value === undefined
    ? null
    : value === JSON_NULL
      ? db.raw("'null'::jsonb")
      : db.raw('?::jsonb', [JSON.stringify(value)])

type StoredRule = {
  subject: string
  action: string
  inverted?: boolean
  conditions?: unknown
  fields?: unknown
}

/**
 * Every single-rule shape the role matrix can store, and some it refuses but a database may
 * still hold: each action that carries sharing, subject, polarity, condition and field list.
 */
function ruleShapes(): StoredRule[] {
  const shapes: StoredRule[] = []
  const conditionShapes = [
    undefined,
    JSON_NULL,
    {},
    { status: 'open' },
    { orgUnitId: '$role.unit' },
    { orgUnitId: { $in: ['$role.unit'] } },
    { notes: '$actor.id' },
    { 'customerId.name': 'x' },
  ]
  const fieldShapes = [undefined, JSON_NULL, ['notes'], []]
  for (const action of ['update', 'manage'])
    for (const subject of ['orders', 'all'])
      for (const inverted of [false, true])
        for (const conditions of conditionShapes)
          for (const fieldList of fieldShapes)
            shapes.push({ subject, action, inverted, conditions, fields: fieldList })
  return shapes
}

/** What a shape sits on: nothing, a wide allow, an allow on the resource, or a wide denial. */
const backgrounds: StoredRule[][] = [
  [],
  [{ subject: 'all', action: 'update' }],
  [{ subject: 'orders', action: 'update' }],
  [
    { subject: 'orders', action: 'update' },
    { subject: 'all', action: 'update', inverted: true },
  ],
]

/** The shapes of earlier reviews (PR #316), each a whole role. */
const allowAll: StoredRule = { subject: 'all', action: 'update' }
const reviewedShapes: Record<string, { rules: StoredRule[]; unit?: boolean }> = {
  denyNullCond: {
    rules: [
      allowAll,
      { subject: 'orders', action: 'update', inverted: true, conditions: JSON_NULL },
    ],
  },
  denyNullFields: {
    rules: [allowAll, { subject: 'orders', action: 'update', inverted: true, fields: JSON_NULL }],
  },
  denyEmptyObj: {
    rules: [allowAll, { subject: 'orders', action: 'update', inverted: true, conditions: {} }],
  },
  denyCond: {
    rules: [
      allowAll,
      { subject: 'orders', action: 'update', inverted: true, conditions: { status: 'x' } },
    ],
  },
  denyFields: {
    rules: [allowAll, { subject: 'orders', action: 'update', inverted: true, fields: ['notes'] }],
  },
  denyRoleUnitWide: {
    rules: [
      allowAll,
      {
        subject: 'orders',
        action: 'update',
        inverted: true,
        conditions: { orgUnitId: '$role.unit' },
      },
    ],
  },
  denyManage: { rules: [allowAll, { subject: 'orders', action: 'manage', inverted: true }] },
  denyAll: {
    rules: [
      { subject: 'orders', action: 'update' },
      { subject: 'all', action: 'update', inverted: true },
    ],
  },
  denyUnit: {
    rules: [allowAll, { subject: 'orders', action: 'update', inverted: true }],
    unit: true,
  },
  allowNullCond: { rules: [{ subject: 'orders', action: 'update', conditions: JSON_NULL }] },
  allowFields: { rules: [{ subject: 'orders', action: 'update', fields: ['notes'] }] },
  allowCond: { rules: [{ subject: 'orders', action: 'update', conditions: { status: 'open' } }] },
  allowRoleUnitOnlyWide: {
    rules: [{ subject: 'orders', action: 'update', conditions: { orgUnitId: '$role.unit' } }],
  },
  allowRoleUnitMixWide: {
    rules: [
      { subject: 'orders', action: 'update', conditions: { orgUnitId: '$role.unit' } },
      { subject: 'orders', action: 'update', conditions: { status: 'open' } },
    ],
  },
  allowRoleUnitMixUnit: {
    rules: [
      { subject: 'orders', action: 'update', conditions: { orgUnitId: '$role.unit' } },
      { subject: 'orders', action: 'update', conditions: { status: 'open' } },
    ],
    unit: true,
  },
  allowManageAllUnit: { rules: [{ subject: 'all', action: 'manage' }], unit: true },
  allowUnit: { rules: [{ subject: 'orders', action: 'update' }], unit: true },
  allowNullCondUnit: {
    rules: [{ subject: 'orders', action: 'update', conditions: JSON_NULL }],
    unit: true,
  },
}

test.group('Saved view audiences: the upgrade backfill', (group) => {
  group.setup(async () => {
    await setup()
  })

  test('the migration keeps exactly who may share, for every rule shape and assignment', async ({
    assert,
  }) => {
    // Back to the schema before the migration: no audience columns, no share rules.
    await db.raw('ALTER TABLE saved_views DROP COLUMN audience_roles, DROP COLUMN audience_units')
    await db('role_rules').where('action', 'share').del()
    const cases: { name: string; rules: StoredRule[]; unit: boolean }[] = []
    for (const unit of [false, true]) {
      const kind = unit ? 'unit' : 'wide'
      ruleShapes().forEach((shape, index) =>
        backgrounds.forEach((background, base) =>
          cases.push({ name: `${kind}:${index}:${base}`, rules: [...background, shape], unit })
        )
      )
      // Roles with only unrelated or excluded rules, to show nobody gains share.
      cases.push(
        { name: `${kind}:viewer`, rules: [{ subject: 'orders', action: 'view' }], unit },
        {
          name: `${kind}:structure`,
          rules: [
            { subject: 'core.org_units', action: 'update' },
            { subject: 'core.users', action: 'update' },
          ],
          unit,
        }
      )
    }
    for (const [name, shape] of Object.entries(reviewedShapes))
      cases.push({ name, rules: shape.rules, unit: shape.unit ?? false })

    const caseRoles = await db('roles')
      .insert(cases.map((entry) => ({ name: `backfill ${entry.name}` })))
      .returning('id')
    const userIds = cases.map((_, index) => 1000 + index)
    await db('users').insert(userIds.map((id) => ({ id })))
    await db('role_rules').insert(
      cases.flatMap((entry, index) =>
        entry.rules.map((rule) => ({
          role_id: caseRoles[index].id,
          subject: rule.subject,
          action: rule.action,
          inverted: rule.inverted ?? false,
          conditions: stored(rule.conditions),
          fields: stored(rule.fields),
        }))
      )
    )
    await db('user_roles').insert(
      cases.map((entry, index) => ({
        user_id: userIds[index],
        role_id: caseRoles[index].id,
        org_unit_id: entry.unit ? 2 : null,
      }))
    )
    // A rule set ActorStore or buildAbility refuses refuses alike before and after.
    const may = async (userId: number, action: string) => {
      try {
        const actor = await new ActorStore(db, registry).load(userId)
        return String(buildAbility(actor.rules, registry.all()).can(action, 'orders'))
      } catch (error) {
        return `throws: ${(error as Error).message}`
      }
    }
    const before = await Promise.all(userIds.map((id) => may(id, 'update')))

    await createSavedViewAudiencesSchema(db)

    const after = await Promise.all(userIds.map((id) => may(id, 'share')))
    const differences = cases
      .map((entry, index) => ({ ...entry, before: before[index], after: after[index] }))
      .filter((entry) => entry.before !== entry.after)
    assert.deepEqual(differences, [], 'share after the migration equals update before it')
    // The matrix reaches every outcome, so the equality is not vacuous.
    assert.includeMembers([...new Set(before)], ['true', 'false'])
    assert.isTrue(before.some((outcome) => outcome.startsWith('throws')))
    assert.deepEqual(
      Object.fromEntries(
        Object.keys(reviewedShapes).map((name) => [
          name,
          before[cases.findIndex((entry) => entry.name === name)],
        ])
      ),
      {
        denyNullCond: 'false',
        denyNullFields: 'false',
        denyEmptyObj: 'true',
        denyCond: 'true',
        denyFields: 'true',
        denyRoleUnitWide: 'false',
        denyManage: 'false',
        denyAll: 'false',
        denyUnit: 'true',
        allowNullCond: 'true',
        allowFields: 'true',
        allowCond: 'true',
        allowRoleUnitOnlyWide: 'false',
        allowRoleUnitMixWide: 'true',
        allowRoleUnitMixUnit: 'true',
        allowManageAllUnit: 'true',
        allowUnit: 'true',
        allowNullCondUnit: 'true',
      }
    )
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

  test('each share copy mirrors its update source, and only what can matter is copied', async ({
    assert,
  }) => {
    await db.raw('ALTER TABLE saved_views DROP COLUMN audience_roles, DROP COLUMN audience_units')
    await db('role_rules').where('action', 'share').del()
    const rules: Record<string, StoredRule[]> = {
      // Conditions come along verbatim, a JSON null and '$role.unit' included.
      conditional: [
        { subject: 'orders', action: 'update', conditions: { status: 'open' } },
        { subject: 'orders', action: 'update', conditions: JSON_NULL },
        {
          subject: 'all',
          action: 'update',
          inverted: true,
          conditions: { orgUnitId: '$role.unit' },
        },
      ],
      // An allow's fields are dropped; field sources with the same conditions merge.
      fieldLimited: [
        { subject: 'orders', action: 'update', fields: ['notes'] },
        { subject: 'orders', action: 'update', fields: ['status'] },
      ],
      // A denial with a field list never refused sharing; one with a JSON null did.
      fieldDenials: [
        { subject: 'orders', action: 'update', inverted: true, fields: ['notes'] },
        { subject: 'orders', action: 'update', inverted: true, fields: JSON_NULL },
      ],
      // manage already grants and denies share.
      manager: [
        { subject: 'orders', action: 'manage' },
        { subject: 'all', action: 'manage', inverted: true },
      ],
      structure: [{ subject: 'core.org_units', action: 'update' }],
      // A share rule already identical to the copy is not duplicated.
      alreadyShares: [
        { subject: 'orders', action: 'update' },
        { subject: 'orders', action: 'share' },
      ],
    }
    const roles: Record<string, number> = {}
    for (const [name, list] of Object.entries(rules)) {
      roles[name] = await role(`mirror ${name}`)
      await db('role_rules').insert(
        list.map((rule) => ({
          role_id: roles[name],
          subject: rule.subject,
          action: rule.action,
          inverted: rule.inverted ?? false,
          conditions: stored(rule.conditions),
          fields: stored(rule.fields),
        }))
      )
    }
    await createSavedViewAudiencesSchema(db)
    const shares = await db('role_rules')
      .where('action', 'share')
      .select('role_id', 'subject', 'inverted', 'fields', db.raw('conditions::text as conditions'))
    const of = (name: string) =>
      shares
        .filter((rule) => rule.role_id === roles[name])
        .map((rule) => ({
          subject: rule.subject,
          inverted: rule.inverted,
          fields: rule.fields,
          conditions: rule.conditions,
        }))
    const share = (subject: string, conditions: string | null = null, inverted = false) => ({
      subject,
      inverted,
      fields: null,
      conditions,
    })
    assert.sameDeepMembers(of('conditional'), [
      share('orders', '{"status": "open"}'),
      share('orders', 'null'),
      share('all', '{"orgUnitId": "$role.unit"}', true),
    ])
    assert.deepEqual(of('fieldLimited'), [share('orders')])
    assert.deepEqual(of('fieldDenials'), [share('orders', null, true)])
    assert.deepEqual(of('manager'), [])
    assert.deepEqual(of('structure'), [])
    assert.deepEqual(of('alreadyShares'), [share('orders')])
  })
})
