import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import { AdulaError, OrgUnitsAdmin, UsersAdmin, canSignIn, type Actor } from 'adula'
import User from '#models/user'
import { adula } from '#services/adula'
import { SCENARIO_PASSWORD, seedScenario, type Scenario } from '#tests/integrated/scenario'

/**
 * Phase 6 acceptance of the integrated-applications plan («المرحلة ٦: القبول»), on a system
 * created by create-adulajs: one criterion per test, in the plan's words. The browser half
 * runs in scripts/test-integrated.mjs.
 */
async function refusal(action: () => Promise<unknown>) {
  try {
    await action()
  } catch (error) {
    if (error instanceof AdulaError) return error
    throw error
  }
  throw new Error('The action was expected to be refused')
}

test.group('Phase 6 acceptance: employees, operations, leaves', (group) => {
  let scenario: Scenario
  let actors: { admin: Actor; khobar: Actor; regional: Actor }
  group.setup(async () => {
    const knex = db.connection().getWriteClient()
    const admin = await User.create({
      email: `acceptance-admin-${randomUUID()}@example.test`,
      password: SCENARIO_PASSWORD,
      fullName: 'مدير النظام',
    })
    const [role] = await knex('roles')
      .insert({ name: `acceptance-admin-${randomUUID()}` })
      .returning('id')
    await knex('role_rules').insert({ role_id: role.id, subject: 'all', action: 'manage' })
    await knex('user_roles').insert({ user_id: admin.id, role_id: role.id })
    scenario = await seedScenario(admin.id, randomUUID().slice(0, 8).toUpperCase())
    const runtime = adula()
    actors = {
      admin: await runtime.actors.load(admin.id),
      khobar: await runtime.actors.load(scenario.users.khobarManager),
      regional: await runtime.actors.load(scenario.users.regionalManager),
    }
  })

  test('one employee resource, and the leave copies nothing of the employee', ({ assert }) => {
    const { registry } = adula()
    // The person is core `users`; the only person profile is the employees application's.
    assert.deepEqual(
      registry
        .all()
        .filter((resource) => resource.personProfile)
        .map((resource) => resource.name),
      ['employees']
    )
    assert.deepEqual(
      registry
        .all()
        .map((resource) => resource.name)
        .sort(),
      ['employees', 'leaves']
    )
    assert.deepEqual(Object.keys(registry.get('leaves').fields).sort(), [
      'employee',
      'endsOn',
      'kind',
      'notes',
      'startsOn',
      'status',
    ])
  })

  test('the facility manager acts on the leaves of the facility through employee.facility', async ({
    assert,
  }) => {
    const { resources, registry } = adula()
    assert.deepEqual(
      registry
        .modules()
        .flatMap((module) => module.defaultRoles ?? [])
        .find((role) => role.key === 'facility_manager')
        ?.rules.filter((rule) => rule.subject === 'leaves')
        .map((rule) => rule.conditions),
      [1, 2, 3].map(() => ({ 'employee.facility': '$role.unit' }))
    )
    const page = await resources.list('leaves', actors.khobar)
    assert.deepEqual(
      page.data.map((row) => Number(row.id)),
      [scenario.leaves.ahmad]
    )
    const hidden = await refusal(() =>
      resources.show('leaves', scenario.leaves.saeed, actors.khobar)
    )
    assert.equal(hidden.status, 403)
    const created = await resources.save('leaves', actors.khobar, {
      employee: scenario.employees.ahmad,
      startsOn: '2030-01-01',
      endsOn: '2030-01-02',
      kind: 'sick',
      status: 'pending',
    })
    assert.equal(created.employee, scenario.employees.ahmad)
    const other = await refusal(() =>
      resources.save('leaves', actors.khobar, {
        employee: scenario.employees.saeed,
        startsOn: '2030-01-01',
        endsOn: '2030-01-02',
        kind: 'sick',
        status: 'pending',
      })
    )
    assert.include([403, 422], other.status)
    // The regional manager, assigned at the region, reaches both facilities.
    const regional = await resources.list('leaves', actors.regional)
    assert.includeMembers(
      regional.data.map((row) => Number(row.id)),
      [scenario.leaves.ahmad, scenario.leaves.saeed]
    )
  })

  test('the facility manager sees the facility employees in «التشغيل», by name', async ({
    assert,
    client,
  }) => {
    // The browser half reads «أحمد الخبر» on this page; this proves what the server sends.
    const page = await adula().resources.list('employees', actors.khobar)
    assert.deepEqual(
      page.data.map((row) => Number(row.id)),
      [scenario.employees.ahmad]
    )
    assert.equal(page.data[0].person, scenario.users.ahmad)
    assert.deepEqual(
      (page.related.person ?? []).map((row) => row.fullName),
      ['أحمد الخبر']
    )
    const manager = await User.findOrFail(scenario.users.khobarManager)
    const response = await client
      .get('/employees/operations')
      .loginAs(manager)
      .header('Accept', 'text/html')
      .withInertia()
    response.assertStatus(200)
    const props = response.body().props
    assert.deepEqual(
      props.employees.data.map((row: { id: number }) => Number(row.id)),
      [scenario.employees.ahmad]
    )
    assert.deepEqual(
      props.employees.related.person.map((row: { fullName: string }) => row.fullName),
      ['أحمد الخبر']
    )
    assert.property(props.onLeave, String(scenario.employees.ahmad))
  })

  test('the leaves show in the employee dialog as related records', async ({ assert }) => {
    const { resources } = adula()
    const own = await resources.list('leaves', actors.khobar, {
      related: { field: 'employee', id: scenario.employees.ahmad },
    })
    assert.isTrue(own.data.every((row) => row.employee === scenario.employees.ahmad))
    assert.include(
      own.data.map((row) => Number(row.id)),
      scenario.leaves.ahmad
    )
    // Another facility's employee is a 404, like a missing one.
    const hidden = await refusal(() =>
      resources.list('leaves', actors.khobar, {
        related: { field: 'employee', id: scenario.employees.saeed },
      })
    )
    assert.equal(hidden.status, 404)
  })

  test('only the enabled record features show', ({ assert }) => {
    const { resources } = adula()
    assert.deepEqual(resources.describe('leaves', actors.admin).features, ['history', 'export'])
    assert.deepEqual(resources.describe('employees', actors.admin).features, ['history', 'export'])
  })

  test('the sidebar matches the architect: one title, «التشغيل» and the lists as tabs', ({
    assert,
  }) => {
    const apps = adula().resources.applications(actors.admin)
    assert.deepEqual(
      apps.map((app) => app.label),
      ['الموظفين']
    )
    assert.deepEqual(
      apps[0].tabs.map((tab) => tab.label),
      ['التشغيل', 'الموظفون', 'الإجازات']
    )
    assert.deepEqual(apps[0].links, [])
    // A facility manager sees the same application, limited to the tabs it may open.
    const manager = adula().resources.applications(actors.khobar)
    assert.deepEqual(
      manager[0].tabs.map((tab) => tab.label),
      ['التشغيل', 'الموظفون', 'الإجازات']
    )
  })

  test('only a creator at the grandparent or above adds a unit; the parent manager is refused', async ({
    assert,
  }) => {
    const knex = db.connection().getWriteClient()
    const units = new OrgUnitsAdmin(knex, adula().registry)
    const department = (actorId: number) =>
      units.create(actorId, {
        parentId: scenario.units.khobar,
        name: `قسم ${randomUUID().slice(0, 6)}`,
        type: 'department',
      })
    const parentManager = await refusal(() => department(scenario.users.khobarManager))
    assert.equal(parentManager.status, 403)
    assert.equal(parentManager.code, 'E_ORG_STRUCTURE')
    // Even the role that carries the creation right is refused when held at the parent.
    const holder = await User.create({
      email: `holder-${randomUUID()}@example.test`,
      password: SCENARIO_PASSWORD,
      fullName: 'حامل دور الإنشاء في المنشأة',
    })
    const regionalRole = await knex('roles').where('key', 'regional_manager').first('id')
    await new UsersAdmin(knex).assignRole(
      scenario.users.admin,
      holder.id,
      Number(regionalRole.id),
      scenario.units.khobar
    )
    const atParent = await refusal(() => department(holder.id))
    assert.equal(atParent.status, 403)
    const created = await department(scenario.users.regionalManager)
    assert.isAbove(created.id, 0)
  })

  test('an employee without sign-in is in units and person fields and cannot sign in', async ({
    assert,
    client,
  }) => {
    const knex = db.connection().getWriteClient()
    const ahmad = await knex('users').where('id', scenario.users.ahmad).first()
    assert.isFalse(canSignIn(ahmad))
    assert.isNull(ahmad.password)
    const membership = await knex('user_org_units')
      .where({ user_id: scenario.users.ahmad, org_unit_id: scenario.units.khobar })
      .first()
    assert.exists(membership)
    const employee = await adula().resources.show(
      'employees',
      scenario.employees.ahmad,
      actors.admin
    )
    assert.equal(employee.data.person, scenario.users.ahmad)
    const login = await client
      .post('/login')
      .withCsrfToken()
      .redirects(0)
      .form({ email: scenario.emails.ahmad, password: SCENARIO_PASSWORD })
    assert.notEqual(login.header('location'), '/')
    const manager = await client
      .post('/login')
      .withCsrfToken()
      .redirects(0)
      .form({ email: scenario.emails.khobarManager, password: SCENARIO_PASSWORD })
    manager.assertHeader('location', '/')
  })
})
