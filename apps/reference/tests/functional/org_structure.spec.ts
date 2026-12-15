import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import type { ApiRequest } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import { OrgUnitsAdmin } from 'adula'
import User from '#models/user'
import { adula } from '#services/adula'
import { enrolTwoFactor, requireTwoFactorForAdministrators } from '#tests/helpers/two_factor'

/**
 * The structure screen outside the administrator-only group (ADR 057 §5): a regional manager
 * whose role carries `core.org_units` actions at the region opens it, sees the region's
 * subtree with the actions the grandparent rule allows, and acts two levels below the region
 * only; the server refuses the rest even when the screen is bypassed.
 */
test.group('Who changes the structure over HTTP (ADR 057 §5)', (group) => {
  let admin: User
  let regional: User
  let member: User
  const ids: Record<string, number> = {}
  const unique = randomUUID().replaceAll('-', '').slice(0, 10)
  const knex = () => db.connection().getWriteClient()
  const password = 'test-only-password-123'
  const asJson = (request: ApiRequest) =>
    request.withCsrfToken().header('Accept', 'application/json')
  const asPage = (request: ApiRequest) => request.header('Accept', 'text/html').withInertia()

  group.setup(async () => {
    const user = (name: string) =>
      User.create({ fullName: name, email: `${name}-${unique}@example.test`, password })
    admin = await user('structure-admin')
    regional = await user('regional')
    member = await user('structure-member')
    const role = async (name: string, rules: { subject: string; action: string }[]) => {
      const [row] = await knex()('roles')
        .insert({ name: `${name}-${unique}` })
        .returning('id')
      await knex()('role_rules').insert(rules.map((rule) => ({ role_id: row.id, ...rule })))
      return row.id as number
    }
    const adminRole = await role('admin', [{ subject: 'all', action: 'manage' }])
    await knex()('user_roles').insert({ user_id: admin.id, role_id: adminRole })
    // The administrator builds the tree with the same service the routes use.
    const units = new OrgUnitsAdmin(knex(), adula().registry)
    const create = async (key: string, parentId: number | null, type: string) => {
      ids[key] = await units
        .create(admin.id, { parentId, name: `${key}-${unique}`, type })
        .then((created) => created.id)
    }
    await create('root', null, 'root')
    await create('region', ids.root, 'region')
    await create('otherRegion', ids.root, 'region')
    await create('facility', ids.region, 'facility')
    await create('clinic', ids.facility, 'clinic')
    const managers = await role('regional managers', [
      { subject: 'core.org_units', action: 'create' },
      { subject: 'core.org_units', action: 'rename' },
    ])
    await knex()('user_roles').insert({
      user_id: regional.id,
      role_id: managers,
      org_unit_id: ids.region,
    })
  })

  test('the screen opens to a structural role and shows what the rule allows', async ({
    client: http,
    assert,
  }) => {
    const page = await asPage(http.get('/admin/org-units').loginAs(regional))
    page.assertStatus(200)
    const props = page.body().props
    const listed = new Map<number, { actions: string[]; childActions: string[] }>(
      props.units.map((unit: { id: number; actions: string[]; childActions: string[] }) => [
        unit.id,
        unit,
      ])
    )
    // The region's subtree only: neither the root nor the other region.
    assert.isFalse(listed.has(ids.root))
    assert.isFalse(listed.has(ids.otherRegion))
    assert.deepEqual(listed.get(ids.region)!.actions, [])
    assert.deepEqual(listed.get(ids.facility)!.actions, [])
    assert.deepEqual(listed.get(ids.facility)!.childActions, ['create'])
    assert.deepEqual(listed.get(ids.clinic)!.actions, ['create', 'rename'])
    assert.deepEqual(props.rootActions, [])
    const shell = await asPage(http.get('/').loginAs(regional))
    assert.isTrue(shell.body().props.canManageStructure)
    assert.isFalse(shell.body().props.isAdmin)
    const adminShell = await asPage(http.get('/').loginAs(admin))
    assert.isFalse(adminShell.body().props.canManageStructure)
    const memberShell = await asPage(http.get('/').loginAs(member))
    assert.isFalse(memberShell.body().props.canManageStructure)
    // The rest of the administration stays closed to the regional manager.
    const users = await asJson(http.get('/admin/users').loginAs(regional))
    users.assertStatus(403)
    // A unit outside the screen answers like a missing one.
    const outside = await asJson(http.get(`/admin/org-units/${ids.otherRegion}`).loginAs(regional))
    outside.assertStatus(404)
    const inside = await asJson(http.get(`/admin/org-units/${ids.clinic}`).loginAs(regional))
    assert.equal(inside.status(), 200, JSON.stringify(inside.body()))
  })

  test('the server applies the grandparent rule to every write', async ({
    client: http,
    assert,
  }) => {
    const refused = async (request: ApiRequest, body: Record<string, unknown> = {}) => {
      const response = await asJson(request.loginAs(regional)).json(body)
      response.assertStatus(403)
      assert.equal(response.body().error.code, 'E_ORG_STRUCTURE')
    }
    // Under the region itself: the region's own role is the parent, not the grandparent.
    await refused(http.post('/admin/org-units'), {
      parentId: ids.region,
      name: `منشأة-${unique}`,
      type: 'facility',
    })
    await refused(http.patch(`/admin/org-units/${ids.facility}`), { name: 'اسم' })
    // Granted actions only: create and rename, not move, code, type or delete.
    await refused(http.post(`/admin/org-units/${ids.clinic}/move`), { parentId: ids.facility })
    await refused(http.post(`/admin/org-units/${ids.clinic}/code`), { code: `C${unique}` })
    await refused(http.post(`/admin/org-units/${ids.clinic}/type`), { type: 'department' })
    await refused(http.delete(`/admin/org-units/${ids.clinic}`))
    const added = await asJson(http.post('/admin/org-units').loginAs(regional)).json({
      parentId: ids.facility,
      name: `عيادة ثانية-${unique}`,
      type: 'clinic',
    })
    added.assertStatus(200)
    const renamed = await asJson(
      http.patch(`/admin/org-units/${ids.clinic}`).loginAs(regional)
    ).json({
      name: `العيادة الرئيسة-${unique}`,
    })
    renamed.assertStatus(200)
    const row = await knex()('org_units').where('id', ids.clinic).first()
    assert.equal(row.name, `العيادة الرئيسة-${unique}`)
    // A person without any structural action is refused before the screen.
    const denied = await asJson(http.post('/admin/org-units').loginAs(member)).json({
      parentId: ids.facility,
      name: 'x',
      type: 'clinic',
    })
    denied.assertStatus(403)
    assert.equal(denied.body().error.code, 'E_FORBIDDEN')
  })

  test('a deployment-wide structural grant needs the second factor (owner decision 2b)', async ({
    client: http,
    assert,
  }) => {
    const designer = await User.create({
      fullName: 'مصمم الهيكل',
      email: `designer-${unique}@example.test`,
      password,
    })
    const [role] = await knex()('roles')
      .insert({ name: `designers-${unique}` })
      .returning('id')
    await knex()('role_rules').insert({
      role_id: role.id,
      subject: 'core.org_units',
      action: 'move',
    })
    await knex()('user_roles').insert({ user_id: designer.id, role_id: role.id })
    const restore = await requireTwoFactorForAdministrators(true)
    try {
      const refused = await asJson(http.get('/admin/org-units').loginAs(designer))
      refused.assertStatus(403)
      assert.equal(refused.body().error.code, 'E_TWO_FACTOR_REQUIRED')
      // A grant at a unit is not deployment-wide: the regional manager is not asked.
      const regionalPage = await asJson(http.get('/admin/org-units').loginAs(regional))
      regionalPage.assertStatus(200)
      await enrolTwoFactor(designer.id)
      const enrolled = await asJson(http.get('/admin/org-units').loginAs(designer))
      enrolled.assertStatus(200)
    } finally {
      await restore()
    }
  })
})
