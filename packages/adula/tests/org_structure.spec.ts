import { test } from '@japa/runner'
import { OrgUnitsAdmin, ResourceRegistry } from '../index.js'
import { db, grantAdministrator, setup } from './helpers.js'
import { addUserProfileColumns } from './helpers/actors.js'
import { failure } from './helpers/failure.js'
import { diagnoseOrgStructureRoles } from '../src/commands/doctor.js'

/**
 * ADR 057 §5 on its own example tree: region → facility → clinic → kitchen, with a sibling
 * facility. A structural change at a position (the parent a unit sits or will sit under)
 * needs the action from a role assigned deployment-wide or at a strict ancestor of that
 * position; the system administrator acts anywhere.
 */
const REGION = 100
const FACILITY = 101
const SIBLING = 102
const CLINIC = 103
const KITCHEN = 104

const ADMIN = 1
const AT_FACILITY = 10
const AT_SIBLING = 11
const AT_CLINIC = 12
const DEPLOYMENT_WIDE = 13
const DISABLED = 14
const NO_SIGN_IN = 15
const AT_REGION = 16
const CREATE_ONLY = 17
const CREATE_ALL = 18

test.group('Who changes the structure (ADR 057 §5)', (group) => {
  const units = new OrgUnitsAdmin(db, new ResourceRegistry().register([]))
  const code = (run: () => Promise<unknown>) => failure(run).then((error) => error.code)
  const refused = (run: () => Promise<unknown>) =>
    failure(run).then((error) => `${error.status} ${error.code}`)
  const FORBIDDEN = '403 E_ORG_STRUCTURE'

  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await db.raw('ALTER TABLE users ADD COLUMN sign_in_enabled boolean NOT NULL DEFAULT true')
    await grantAdministrator(ADMIN)
    await db('org_units').insert([
      { id: REGION, name: 'المنطقة', type: 'region', path: `${REGION}` },
      {
        id: FACILITY,
        parent_id: REGION,
        name: 'المنشأة',
        type: 'facility',
        path: `${REGION}.${FACILITY}`,
      },
      {
        id: SIBLING,
        parent_id: REGION,
        name: 'منشأة أخرى',
        type: 'facility',
        path: `${REGION}.${SIBLING}`,
      },
      {
        id: CLINIC,
        parent_id: FACILITY,
        name: 'العيادة',
        type: 'clinic',
        path: `${REGION}.${FACILITY}.${CLINIC}`,
      },
      {
        id: KITCHEN,
        parent_id: CLINIC,
        name: 'المطبخ',
        type: 'kitchen',
        path: `${REGION}.${FACILITY}.${CLINIC}.${KITCHEN}`,
      },
    ])
    await db.raw(
      "SELECT setval(pg_get_serial_sequence('org_units','id'), (SELECT max(id) FROM org_units))"
    )
    const role = async (name: string, rules: { subject: string; action: string }[]) => {
      const [row] = await db('roles').insert({ name }).returning('id')
      await db('role_rules').insert(rules.map((rule) => ({ role_id: row.id, ...rule })))
      return row.id as number
    }
    const structure = await role(
      'structure',
      ['create', 'rename', 'code', 'retype', 'move', 'delete'].map((action) => ({
        subject: 'core.org_units',
        action,
      }))
    )
    const createOnly = await role('create units', [{ subject: 'core.org_units', action: 'create' }])
    // A data-entry role: `create all` creates records, never units.
    const createAll = await role('data entry', [{ subject: 'all', action: 'create' }])
    await db('users').insert([
      { id: AT_FACILITY },
      { id: AT_SIBLING },
      { id: AT_CLINIC },
      { id: DEPLOYMENT_WIDE },
      { id: DISABLED, disabled_at: db.fn.now() },
      { id: NO_SIGN_IN, sign_in_enabled: false },
      { id: AT_REGION },
      { id: CREATE_ONLY },
      { id: CREATE_ALL },
    ])
    await db('user_roles').insert([
      { user_id: AT_FACILITY, role_id: structure, org_unit_id: FACILITY },
      { user_id: AT_SIBLING, role_id: structure, org_unit_id: SIBLING },
      { user_id: AT_CLINIC, role_id: structure, org_unit_id: CLINIC },
      { user_id: DEPLOYMENT_WIDE, role_id: structure, org_unit_id: null },
      { user_id: DISABLED, role_id: structure, org_unit_id: REGION },
      { user_id: NO_SIGN_IN, role_id: structure, org_unit_id: REGION },
      { user_id: AT_REGION, role_id: structure, org_unit_id: REGION },
      { user_id: CREATE_ONLY, role_id: createOnly, org_unit_id: REGION },
      { user_id: CREATE_ALL, role_id: createAll, org_unit_id: null },
    ])
  })

  const unit = (parentId: number | null, name = 'وحدة') => ({ parentId, name, type: 'kitchen' })

  test('creating needs the grandparent or higher, never the parent, a sibling or below', async ({
    assert,
  }) => {
    // The facility's own role cannot add under the facility…
    assert.equal(await refused(() => units.create(AT_FACILITY, unit(FACILITY))), FORBIDDEN)
    // …but adds under the clinic, two levels below the facility.
    const added = await units.create(AT_FACILITY, unit(CLINIC, 'مطبخ ثان'))
    assert.equal(added.path, `${REGION}.${FACILITY}.${CLINIC}.${added.id}`)
    // A sibling facility's role, and the clinic's own role, cannot add under the clinic.
    assert.equal(await refused(() => units.create(AT_SIBLING, unit(CLINIC))), FORBIDDEN)
    assert.equal(await refused(() => units.create(AT_CLINIC, unit(CLINIC))), FORBIDDEN)
    // The clinic's role adds under the kitchen, two levels below the clinic.
    await units.create(AT_CLINIC, unit(KITCHEN, 'رف'))
    // Under the region (no grandparent) and at the root: the administrator only.
    for (const actor of [AT_REGION, DEPLOYMENT_WIDE, AT_FACILITY]) {
      assert.equal(await refused(() => units.create(actor, unit(REGION))), FORBIDDEN)
      assert.equal(await refused(() => units.create(actor, unit(null))), FORBIDDEN)
    }
    const underRegion = await units.create(ADMIN, unit(REGION, 'منشأة ثالثة'))
    const root = await units.create(ADMIN, unit(null, 'منطقة ثانية'))
    assert.equal(underRegion.path, `${REGION}.${underRegion.id}`)
    assert.equal(root.path, `${root.id}`)
    // A deployment-wide grant acts wherever a grandparent exists.
    await units.create(DEPLOYMENT_WIDE, unit(FACILITY, 'عيادة ثانية'))
    await units.create(AT_REGION, unit(FACILITY, 'عيادة ثالثة'))
  })

  test('disabled holders, holders without sign-in and other subjects never qualify', async ({
    assert,
  }) => {
    assert.equal(await refused(() => units.create(DISABLED, unit(FACILITY))), FORBIDDEN)
    assert.equal(await refused(() => units.create(NO_SIGN_IN, unit(FACILITY))), FORBIDDEN)
    assert.equal(await refused(() => units.create(CREATE_ALL, unit(FACILITY))), FORBIDDEN)
    assert.equal(await refused(() => units.create(2, unit(FACILITY))), FORBIDDEN)
    assert.equal(await refused(() => units.create(9999, unit(FACILITY))), FORBIDDEN)
    // One action is one action: creating does not rename.
    const made = await units.create(CREATE_ONLY, unit(FACILITY, 'عيادة رابعة'))
    assert.equal(await refused(() => units.rename(CREATE_ONLY, made.id, 'اسم')), FORBIDDEN)
    // The rule is read fresh: withdrawing the assignment withdraws the right at once.
    await db('user_roles').where('user_id', CREATE_ONLY).delete()
    assert.equal(await refused(() => units.create(CREATE_ONLY, unit(FACILITY))), FORBIDDEN)
  })

  test('rename, code, retype and delete follow the same rule at the unit position', async ({
    assert,
  }) => {
    const shelf = await units.create(ADMIN, unit(CLINIC, 'رف التبريد'))
    // The shelf sits under the clinic: the facility's role and higher may change it.
    for (const actor of [AT_CLINIC, AT_SIBLING, DISABLED, NO_SIGN_IN]) {
      assert.equal(await refused(() => units.rename(actor, shelf.id, 'اسم')), FORBIDDEN)
      assert.equal(await refused(() => units.setCode(actor, shelf.id, 'S1')), FORBIDDEN)
      assert.equal(await refused(() => units.retype(actor, shelf.id, 'store')), FORBIDDEN)
      assert.equal(await refused(() => units.delete(actor, shelf.id)), FORBIDDEN)
    }
    await units.rename(AT_FACILITY, shelf.id, 'رف التبريد الكبير')
    await units.setCode(AT_FACILITY, shelf.id, 'SHELF-1')
    await units.retype(AT_FACILITY, shelf.id, 'store')
    const row = await db('org_units').where('id', shelf.id).first()
    assert.deepInclude(row, { name: 'رف التبريد الكبير', code: 'SHELF-1', type: 'store' })
    // The clinic sits under the facility: the facility's role cannot change it.
    assert.equal(await refused(() => units.rename(AT_FACILITY, CLINIC, 'اسم')), FORBIDDEN)
    assert.equal(await refused(() => units.delete(AT_FACILITY, CLINIC)), FORBIDDEN)
    await units.rename(AT_REGION, CLINIC, 'العيادة الرئيسة')
    await units.delete(AT_FACILITY, shelf.id)
    assert.notExists(await db('org_units').where('id', shelf.id).first())
    // A refusal never reaches the activity log.
    const logged = await db('activities')
      .where({ resource: 'core.org_units', record_id: shelf.id })
      .orderBy('id')
      .pluck('actor_id')
    assert.deepEqual(logged, [ADMIN, AT_FACILITY, AT_FACILITY, AT_FACILITY, AT_FACILITY])
  })

  test('a move needs the rule at both the old and the new position', async ({ assert }) => {
    const shelf = await units.create(ADMIN, unit(CLINIC, 'رف متنقل'))
    // From under the clinic (the facility may act) to under the sibling (it may not).
    assert.equal(await refused(() => units.move(AT_FACILITY, shelf.id, SIBLING)), FORBIDDEN)
    // The region's role may act at both positions.
    await units.move(AT_REGION, shelf.id, SIBLING)
    assert.equal(await refused(() => units.move(AT_FACILITY, shelf.id, CLINIC)), FORBIDDEN)
    // Neither the clinic's role nor anyone but the administrator moves to the root level.
    assert.equal(await refused(() => units.move(AT_REGION, shelf.id, REGION)), FORBIDDEN)
    assert.equal(await refused(() => units.move(DEPLOYMENT_WIDE, shelf.id, null)), FORBIDDEN)
    await units.move(DEPLOYMENT_WIDE, shelf.id, CLINIC)
    // Only the administrator learns that a unit id is missing; others get the refusal.
    assert.equal(await code(() => units.move(AT_REGION, shelf.id, 9999)), 'E_ORG_STRUCTURE')
    assert.equal(await code(() => units.rename(AT_REGION, 9999, 'x')), 'E_ORG_STRUCTURE')
    assert.equal(await code(() => units.move(ADMIN, shelf.id, 9999)), 'E_ORG_NOT_FOUND')
    await units.move(ADMIN, shelf.id, REGION)
    const row = await db('org_units').where('id', shelf.id).first()
    assert.equal(String(row.path), `${REGION}.${shelf.id}`)
  })

  test('the structure screen lists each unit with the actions the rule allows', async ({
    assert,
  }) => {
    assert.isNull(await units.structure(2, 'all'))
    assert.isNull(await units.structure(DISABLED, 'all'))
    assert.isNull(await units.structure(CREATE_ALL, 'all'))
    const screen = (await units.structure(AT_FACILITY, [`${REGION}.${FACILITY}`]))!
    assert.isFalse(screen.administrator)
    assert.deepEqual(screen.rootActions, [])
    const node = (id: number) => screen.units.find((entry) => entry.id === id)
    // Outside the actor's scope and reach: the sibling and the region are not listed.
    assert.notExists(node(SIBLING))
    assert.notExists(node(REGION))
    assert.deepEqual(node(FACILITY)!.actions, [])
    assert.deepEqual(node(FACILITY)!.childActions, [])
    assert.deepEqual(node(CLINIC)!.actions, [])
    assert.deepEqual(node(CLINIC)!.childActions, ['create', 'move'])
    assert.deepEqual(node(KITCHEN)!.actions, [
      'create',
      'rename',
      'code',
      'retype',
      'move',
      'delete',
    ])
    const admin = (await units.structure(ADMIN, 'all'))!
    assert.isTrue(admin.administrator)
    assert.deepEqual(admin.rootActions, ['create', 'move'])
    assert.includeMembers(
      admin.units.map((entry) => entry.id),
      [REGION, FACILITY, SIBLING, CLINIC, KITCHEN]
    )
  })

  test('doctor org.structure_roles warns about a grant that can never apply', async ({
    assert,
  }) => {
    assert.equal(await diagnoseOrgStructureRoles(db).then((result) => result.status), 'pass')
    const leaf = await units.create(ADMIN, unit(KITCHEN, 'درج'))
    const [role] = await db('roles').insert({ name: 'kitchen keepers' }).returning('id')
    await db('role_rules').insert([
      { role_id: role.id, subject: 'core.org_units', action: 'rename' },
    ])
    await db('user_roles').insert({ user_id: AT_CLINIC, role_id: role.id, org_unit_id: leaf.id })
    const finding = await diagnoseOrgStructureRoles(db)
    assert.equal(finding.status, 'warn')
    assert.include(finding.message, 'kitchen keepers')
    assert.notInclude(finding.message, 'structure,')
    // A deployment-wide assignment applies everywhere a grandparent exists.
    await db('user_roles').insert({ user_id: AT_CLINIC, role_id: role.id, org_unit_id: null })
    assert.equal(await diagnoseOrgStructureRoles(db).then((result) => result.status), 'pass')
  })

  test('refusals win, narrowed grants grant nothing and paths compare by whole ids', async ({
    assert,
  }) => {
    const role = async (name: string, rules: Record<string, unknown>[]) => {
      const [row] = await db('roles').insert({ name }).returning('id')
      await db('role_rules').insert(rules.map((rule) => ({ role_id: row.id, ...rule })))
      return row.id as number
    }
    const all = ['create', 'rename', 'code', 'retype', 'move', 'delete'].map((action) => ({
      subject: 'core.org_units',
      action,
    }))
    // A root whose id is a prefix of the region's: `10` is not an ancestor of `100.101`.
    await db('org_units').insert({ id: 10, name: 'جذر قصير', type: 'region', path: '10' })
    const prefix = await role('prefix holders', all)
    const refusing = await role('no creating', [
      { subject: 'core.org_units', action: 'create', inverted: true },
    ])
    const conditional = await role('conditional', [
      { subject: 'core.org_units', action: 'create', conditions: JSON.stringify({ name: 'x' }) },
      { subject: 'core.org_units', action: 'rename', fields: JSON.stringify(['name']) },
    ])
    await db('users').insert([{ id: 19 }, { id: 20 }, { id: 21 }])
    await db('user_roles').insert([
      { user_id: 19, role_id: prefix, org_unit_id: 10 },
      { user_id: 20, role_id: prefix, org_unit_id: REGION },
      { user_id: 20, role_id: refusing, org_unit_id: null },
      { user_id: 21, role_id: conditional, org_unit_id: null },
    ])
    assert.equal(await refused(() => units.create(19, unit(FACILITY))), FORBIDDEN)
    assert.equal(await refused(() => units.create(20, unit(FACILITY))), FORBIDDEN)
    await units.rename(20, CLINIC, 'العيادة')
    assert.equal(await refused(() => units.create(21, unit(FACILITY))), FORBIDDEN)
    assert.equal(await refused(() => units.rename(21, CLINIC, 'اسم')), FORBIDDEN)
  })

  test('a move never widens what the mover sees (owner decision 1b)', async ({ assert }) => {
    const outside = await units.create(ADMIN, unit(CLINIC, 'مخزن العيادة'))
    const inside = await units.create(ADMIN, unit(SIBLING, 'مخزن المنشأة الأخرى'))
    // The region's manager is a member of the sibling facility only.
    await db('user_org_units').insert({ user_id: AT_REGION, org_unit_id: SIBLING })
    // The screen marks which units lie in the mover's scope, so it never offers a move of a
    // unit from outside it to a target inside it.
    const screen = (await units.structure(AT_REGION, 'all'))!
    const inScope = (id: number) => screen.units.find((entry) => entry.id === id)!.inScope
    assert.isTrue(inScope(SIBLING))
    assert.isTrue(inScope(inside.id))
    assert.isFalse(inScope(CLINIC))
    assert.isFalse(inScope(outside.id))
    // A unit outside the mover's scope may not land inside it…
    assert.equal(await refused(() => units.move(AT_REGION, outside.id, SIBLING)), FORBIDDEN)
    assert.equal(await refused(() => units.move(AT_REGION, outside.id, inside.id)), FORBIDDEN)
    // …nor may a unit whose subtree only partly lies in the scope.
    const holder = await units.create(ADMIN, unit(CLINIC, 'قسم'))
    const child = await units.create(ADMIN, unit(holder.id, 'وحدة فرعية'))
    await db('user_org_units').insert({ user_id: AT_REGION, org_unit_id: child.id })
    assert.equal(await refused(() => units.move(AT_REGION, holder.id, SIBLING)), FORBIDDEN)
    // Moves that keep or narrow the scope stay allowed.
    await units.move(AT_REGION, outside.id, FACILITY)
    await units.move(AT_REGION, inside.id, CLINIC)
    // Once out of the scope, bringing it back would widen it again.
    assert.equal(await refused(() => units.move(AT_REGION, inside.id, SIBLING)), FORBIDDEN)
    // The administrator, a member of no unit here, widens nothing and may move it back.
    await units.move(ADMIN, inside.id, SIBLING)
    await db('user_org_units').where('user_id', AT_REGION).delete()
  })

  test('a deployment-wide structural grant is told apart for the second factor (2b)', async ({
    assert,
  }) => {
    const rights = (actor: number) => units.rights(actor)
    assert.isTrue(await rights(DEPLOYMENT_WIDE).then((r) => r.deploymentWide()))
    assert.isTrue(await rights(ADMIN).then((r) => r.deploymentWide()))
    assert.isFalse(await rights(AT_REGION).then((r) => r.deploymentWide()))
    assert.isFalse(await rights(CREATE_ALL).then((r) => r.deploymentWide()))
  })
})
