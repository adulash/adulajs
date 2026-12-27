import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import type { ApiRequest } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import limiter from '@adonisjs/limiter/services/main'
import User from '#models/user'
import { UserInvitations } from 'adula'
import UserInvitationNotification from '#mails/user_invitation_notification'

const knex = () => db.connection().getWriteClient()
const address = () => `person-${randomUUID()}@example.test`
const password = 'person-password-123'

/**
 * ADR 058 §2, §4, §5: an administrator adds a person without sign-in, activates it through an
 * invitation that names the person, and stops it again without disabling them.
 */
test.group('Persons and sign-in activation', (group) => {
  let admin: User
  const asJson = (request: ApiRequest) =>
    request.withCsrfToken().header('Accept', 'application/json')
  group.setup(async () => {
    admin = await User.create({ email: address(), password, fullName: 'مدير الأشخاص' })
    const [role] = await knex()('roles')
      .insert({ name: `persons-${randomUUID()}` })
      .returning('id')
    await knex()('role_rules').insert({ role_id: role.id, subject: 'all', action: 'manage' })
    await knex()('user_roles').insert({ role_id: role.id, user_id: admin.id })
  })
  group.each.setup(async () => {
    await limiter.clear(['memory'])
  })

  /** Adds a person over HTTP and returns their id. */
  async function addPerson(
    client: { post: (url: string) => ApiRequest },
    input: { fullName: string; email?: string }
  ) {
    const created = await asJson(client.post('/admin/users').loginAs(admin)).json(input)
    created.assertStatus(201)
    return Number(created.body().data.id)
  }

  /** Sends the activation invitation for a person and returns its token. */
  async function activation(
    client: { post: (url: string) => ApiRequest },
    id: number,
    email?: string
  ) {
    const { mails } = mail.fake()
    try {
      const sent = await asJson(client.post(`/admin/users/${id}/invite`).loginAs(admin)).json(
        email ? { email } : {}
      )
      sent.assertStatus(200)
      const [notification] = mails.sent(
        (entry) => entry instanceof UserInvitationNotification
      ) as UserInvitationNotification[]
      return notification.invitationUrl.split('/').pop()!
    } finally {
      mail.restore()
    }
  }

  const accept = (client: { post: (url: string) => ApiRequest }, token: string) =>
    asJson(client.post(`/invitations/${token}`)).json({
      password,
      passwordConfirmation: password,
    })

  test('a person added with a name only is activated by an invitation naming them', async ({
    client,
    assert,
  }) => {
    const id = await addPerson(client, { fullName: 'ممرضة بلا دخول' })
    const stored = await knex()('users').where('id', id).first()
    assert.isNull(stored.email)
    assert.isNull(stored.password)
    assert.isFalse(stored.sign_in_enabled)
    const listed = await asJson(client.get(`/admin/users/${id}`).loginAs(admin))
    assert.equal(listed.body().user.signIn, 'none')

    // Without a stored e-mail the invitation needs one.
    const missing = await asJson(client.post(`/admin/users/${id}/invite`).loginAs(admin)).json({})
    missing.assertStatus(422)
    const email = address()
    const token = await activation(client, id, email)
    const invited = await asJson(client.get(`/admin/users/${id}`).loginAs(admin))
    assert.equal(invited.body().user.signIn, 'invited')

    const users = Number((await knex()('users').count('* as count').first())!.count)
    const accepted = await accept(client, token)
    accepted.assertStatus(200)
    assert.equal(accepted.body().data.id, id)
    // The same row is activated: no second user, the e-mail proven, sign-in on.
    assert.equal(Number((await knex()('users').count('* as count').first())!.count), users)
    const person = await knex()('users').where('id', id).first()
    assert.equal(person.email, email)
    assert.isTrue(person.sign_in_enabled)
    assert.isNotNull(person.email_verified_at)
    assert.equal(await User.verifyCredentials(email, password).then((value) => value.id), id)
    assert.lengthOf(
      await knex()('activities').where({ record_id: id, action: 'sign_in_activated' }),
      1
    )
    // Already active: a second invitation is refused.
    const again = await asJson(client.post(`/admin/users/${id}/invite`).loginAs(admin)).json({})
    again.assertStatus(409)
    assert.equal(again.body().error.code, 'E_SIGN_IN_ACTIVE')
  })

  test('a person refused at sign-in signs in with the password set on accepting the invitation', async ({
    client,
    assert,
  }) => {
    // ADR 058 §4 and §6: refused before activation, accepted after it.
    const email = address()
    const id = await addPerson(client, { fullName: 'فني يُفعَّل دخوله', email })
    const signIn = () =>
      client.post('/login').withCsrfToken().redirects(0).form({ email, password })
    const refused = await signIn()
    refused.assertStatus(302)
    refused.assertHeader('location', '/login')
    assert.lengthOf(await knex()('user_sessions').where('user_id', id), 0)

    await limiter.clear(['memory'])
    const accepted = await accept(client, await activation(client, id))
    accepted.assertStatus(200)
    const ok = await signIn()
    ok.assertStatus(302)
    ok.assertHeader('location', '/')
    assert.lengthOf(await knex()('user_sessions').where('user_id', id).whereNull('revoked_at'), 1)
    assert.lengthOf(
      await knex()('activities').where({ resource: 'users', record_id: id, action: 'login' }),
      1
    )
  })

  test('acceptance is refused once the person was disabled, activated or their e-mail taken', async ({
    client,
    assert,
  }) => {
    // The invite grant alone never activates a person: they may hold any role.
    const inviter = await User.create({ email: address(), password, fullName: 'داعٍ' })
    const [inviteRole] = await knex()('roles')
      .insert({ name: `invite-only-${randomUUID()}` })
      .returning('id')
    await knex()('role_rules').insert({
      role_id: inviteRole.id,
      subject: 'core.users',
      action: 'invite',
    })
    await knex()('user_roles').insert({ role_id: inviteRole.id, user_id: inviter.id })
    const target = await addPerson(client, { fullName: 'هدف الدعوة', email: address() })
    const refused = await new UserInvitations(knex())
      .invite(inviter.id, { userId: target }, async () => {})
      .catch((error) => error)
    assert.equal(refused.code, 'E_FORBIDDEN')
    assert.lengthOf(await knex()('user_invitations').where('user_id', target), 0)

    // Disabled meanwhile.
    const disabled = await addPerson(client, { fullName: 'معطّل لاحقًا', email: address() })
    const disabledToken = await activation(client, disabled)
    await knex()('users').where('id', disabled).update({ disabled_at: new Date() })
    await accept(client, disabledToken).then((response) => response.assertStatus(422))
    assert.isFalse(
      await knex()('users')
        .where('id', disabled)
        .first()
        .then((value) => value.sign_in_enabled)
    )

    // E-mail taken by another account meanwhile.
    const taken = await addPerson(client, { fullName: 'بريده أُخذ' })
    const email = address()
    const takenToken = await activation(client, taken, email)
    await User.create({ email, password, fullName: 'سبق إليه' })
    await accept(client, takenToken).then((response) => response.assertStatus(422))
    assert.isNull(
      await knex()('users')
        .where('id', taken)
        .first()
        .then((value) => value.email)
    )

    // Activated by another route meanwhile: the token no longer activates anything.
    const active = await addPerson(client, { fullName: 'فُعّل', email: address() })
    const activeToken = await activation(client, active)
    await knex()('users')
      .where('id', active)
      .update({ sign_in_enabled: true, password: 'hash-from-elsewhere' })
    await accept(client, activeToken).then((response) => response.assertStatus(422))
    assert.equal(
      await knex()('users')
        .where('id', active)
        .first()
        .then((value) => value.password),
      'hash-from-elsewhere'
    )
  })

  test('stop sign-in ends sessions and tokens, keeps units and roles, and refuses self', async ({
    client,
    assert,
  }) => {
    const email = address()
    const id = await addPerson(client, { fullName: 'موظف يتوقف دخوله', email })
    await accept(client, await activation(client, id))
    const [unit] = await knex()('org_units')
      .insert({ name: 'وحدة الإيقاف', type: 'root', path: `s${randomUUID().replaceAll('-', '')}` })
      .returning('id')
    await asJson(client.post(`/admin/users/${id}/org-units`).loginAs(admin)).json({
      orgUnitId: unit.id,
    })
    const [role] = await knex()('roles')
      .insert({ name: `stop-${randomUUID()}` })
      .returning('id')
    await asJson(client.post(`/admin/users/${id}/roles`).loginAs(admin)).json({ roleId: role.id })
    const user = await User.findOrFail(id)
    await User.accessTokens.create(user)
    await knex()('user_sessions').insert({ id: randomUUID(), user_id: id })

    const self = await asJson(client.post(`/admin/users/${admin.id}/stop-sign-in`).loginAs(admin))
    self.assertStatus(422)
    assert.equal(self.body().error.code, 'E_SELF_SIGN_IN')

    const stopped = await asJson(client.post(`/admin/users/${id}/stop-sign-in`).loginAs(admin))
    stopped.assertStatus(200)
    const row = await knex()('users').where('id', id).first()
    assert.isFalse(row.sign_in_enabled)
    assert.isNull(row.disabled_at)
    assert.lengthOf(await knex()('user_sessions').where('user_id', id).whereNull('revoked_at'), 0)
    assert.lengthOf(await knex()('auth_access_tokens').where('tokenable_id', id), 0)
    const shown = await asJson(client.get(`/admin/users/${id}`).loginAs(admin))
    assert.equal(shown.body().user.signIn, 'none')
    assert.lengthOf(shown.body().user.orgUnits, 1)
    assert.lengthOf(shown.body().user.roles, 1)
    // The stored password no longer signs in; activation needs a new invitation.
    const signIn = await client
      .post('/login')
      .withCsrfToken()
      .header('Accept', 'application/json')
      .json({ email, password })
    assert.notEqual(signIn.status(), 200)
    // A new invitation for the same address waits a minute, as any resend.
    await knex()('user_invitations')
      .where('user_id', id)
      .update({ created_at: new Date(Date.now() - 120_000) })
    const token = await activation(client, id)
    await accept(client, token).then((response) => response.assertStatus(200))
    assert.isTrue(
      await knex()('users')
        .where('id', id)
        .first()
        .then((value) => value.sign_in_enabled)
    )
  })
})
