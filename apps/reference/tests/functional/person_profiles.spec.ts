import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import type { ApiRequest } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'

/**
 * The person page (ADR 058 §7): the staff application's job profile shows as a tab on the
 * person's page, one live profile per person, the person fixed once created.
 */
test.group('Person profiles over HTTP (ADR 058 §7)', (group) => {
  let admin: User
  let personId: number
  let otherId: number
  const unique = randomUUID().replaceAll('-', '').slice(0, 10)
  const knex = () => db.connection().getWriteClient()
  const asJson = (request: ApiRequest) =>
    request.withCsrfToken().header('Accept', 'application/json')
  const asPage = (request: ApiRequest) => request.header('Accept', 'text/html').withInertia()

  group.setup(async () => {
    admin = await User.create({
      fullName: 'مدير الأشخاص',
      email: `people-admin-${unique}@example.test`,
      password: 'test-only-password-123',
    })
    const [role] = await knex()('roles')
      .insert({ name: `people-admin-${unique}`, permission_level: 1 })
      .returning('id')
    await knex()('role_rules').insert({ role_id: role.id, subject: 'all', action: 'manage' })
    await knex()('user_roles').insert({ user_id: admin.id, role_id: role.id })
    const [unit] = await knex()('org_units')
      .insert({ name: 'وحدة الأشخاص', type: 'root', path: `ppl${unique}` })
      .returning('id')
    // Two persons without sign-in, members of the administrator's unit (ADR 058 §3).
    const persons = await knex()('users')
      .insert([
        {
          full_name: `ممرضة ${unique}`,
          sign_in_enabled: false,
          created_at: new Date(),
          updated_at: new Date(),
        },
        {
          full_name: `فني ${unique}`,
          sign_in_enabled: false,
          created_at: new Date(),
          updated_at: new Date(),
        },
      ])
      .returning('id')
    personId = persons[0].id
    otherId = persons[1].id
    await knex()('user_org_units').insert([
      { user_id: admin.id, org_unit_id: unit.id },
      { user_id: personId, org_unit_id: unit.id },
      { user_id: otherId, org_unit_id: unit.id },
    ])
  })

  test('one job profile per person, shown on the person page, its person fixed', async ({
    client,
    assert,
  }) => {
    const before = await asPage(client.get(`/admin/users/${personId}`).loginAs(admin))
    before.assertStatus(200)
    const [empty] = before.body().props.profiles
    assert.equal(empty.resource, 'staff_profiles')
    assert.equal(empty.label, 'الملف الوظيفي')
    assert.isNull(empty.profile)
    assert.isTrue(empty.canCreate)
    // The create form starts on the person and keeps the field for the person page.
    const view = await asJson(
      client.get('/resources/staff_profiles/create/view').loginAs(admin)
    ).qs({ 'defaults[person]': personId })
    view.assertStatus(200)
    assert.equal(view.body().view.editor.defaults.person, personId)
    assert.isTrue(view.body().view.editor.personFixed)
    const created = await asJson(client.post('/resources/staff_profiles').loginAs(admin)).json({
      person: personId,
      jobTitle: 'ممرضة',
      licenseNo: `L-${unique}`,
    })
    created.assertStatus(201)
    const profileId: number = created.body().data.id
    const second = await asJson(client.post('/resources/staff_profiles').loginAs(admin)).json({
      person: personId,
      jobTitle: 'ثانٍ',
    })
    second.assertStatus(409)
    const moved = await asJson(
      client.patch(`/resources/staff_profiles/${profileId}`).loginAs(admin)
    ).json({ person: otherId, jobTitle: 'ممرضة' })
    moved.assertStatus(422)
    assert.equal(moved.body().error.code, 'E_PROFILE_PERSON_FIXED')
    const after = await asPage(client.get(`/admin/users/${personId}`).loginAs(admin))
    const [shown] = after.body().props.profiles
    assert.equal(shown.profile.data.jobTitle, 'ممرضة')
    assert.isTrue(shown.profile.canUpdate)
    assert.isFalse(shown.canCreate)
    // Another person's page has its own, missing profile.
    const other = await asPage(client.get(`/admin/users/${otherId}`).loginAs(admin))
    assert.isNull(other.body().props.profiles[0].profile)
  })
})
