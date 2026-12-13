import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import limiter from '@adonisjs/limiter/services/main'
import User from '#models/user'
import { seedActor } from '#tests/helpers/ui_fixtures'

const PASSWORD = 'sign-in-state-password-123'
const knex = () => db.connection().getWriteClient()
const makeUser = () =>
  User.create({
    email: `sign-in-${randomUUID()}@example.test`,
    fullName: 'شخص',
    password: PASSWORD,
  })
const stop = (id: number) => knex()('users').where('id', id).update({ sign_in_enabled: false })
const resume = (id: number) => knex()('users').where('id', id).update({ sign_in_enabled: true })

// ADR 058 §6: every sign-in path checks canSignIn. A stopped person keeps the e-mail and
// password, so each refusal below is the state check and not a missing credential.
test.group('Sign-in state', (group) => {
  group.each.setup(() => limiter.clear(['memory']))

  test('the starter migration keeps every user able to sign in and guards credentials', async ({
    assert,
  }) => {
    const user = await makeUser()
    const row = await knex()('users').where('id', user.id).first('sign_in_enabled')
    assert.isTrue(row.sign_in_enabled)
    // A person without sign-in may have neither e-mail nor password.
    const [person] = await knex()('users')
      .insert({
        full_name: 'بلا دخول',
        sign_in_enabled: false,
        created_at: knex().fn.now(),
        updated_at: knex().fn.now(),
      })
      .returning('id')
    assert.isAbove(Number(person.id), 0)
    // Anyone who may sign in needs both.
    try {
      await assert.rejects(
        () => knex()('users').where('id', person.id).update({ sign_in_enabled: true }),
        /users_sign_in_credentials/
      )
    } finally {
      await knex()('users').where('id', person.id).delete()
    }
  })

  test('password sign-in answers like a wrong password and records no login', async ({
    client,
    assert,
  }) => {
    const user = await makeUser()
    await stop(user.id)
    const login = await client
      .post('/login')
      .withCsrfToken()
      .redirects(0)
      .form({ email: user.email, password: PASSWORD })
    login.assertStatus(302)
    login.assertHeader('location', '/login')
    assert.deepEqual(login.flashMessages().inputErrorsBag, {
      email: ['البريد الإلكتروني أو كلمة المرور غير صحيحة'],
    })
    assert.isUndefined(login.session().auth_web)
    await resume(user.id)
    const accepted = await client
      .post('/login')
      .withCsrfToken()
      .redirects(0)
      .form({ email: user.email, password: PASSWORD })
    accepted.assertHeader('location', '/')
  })

  test('an open session ends, and MCP refuses the person, on the next request', async ({
    client,
  }) => {
    const user = await makeUser()
    const before = await client.get('/account/profile').loginAs(user).withInertia()
    before.assertStatus(200)
    await stop(user.id)
    const page = await client.get('/account/profile').loginAs(user).redirects(0)
    page.assertStatus(302)
    page.assertHeader('location', '/login')
    const json = await client
      .get('/account/profile')
      .loginAs(user)
      .header('Accept', 'application/json')
    json.assertStatus(401)
    const mcp = await client
      .post('/mcp')
      .loginAs(user)
      .withCsrfToken()
      .header('Accept', 'application/json')
      .header('MCP-Session-Id', 'test')
      .json({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    mcp.assertStatus(401)
  })

  test('password reset sends nothing and keeps the neutral answer', async ({ client, assert }) => {
    const user = await makeUser()
    await stop(user.id)
    const { mails } = mail.fake()
    try {
      const request = await client
        .post('/password/forgot')
        .withCsrfToken()
        .redirects(0)
        .form({ email: user.email })
      request.assertHeader('location', '/password/forgot')
      assert.lengthOf(mails.sent(), 0)
      assert.lengthOf(await knex()('password_reset_tokens').where({ user_id: user.id }), 0)
    } finally {
      mail.restore()
    }
  })

  test('an API token of a person whose sign-in stopped is refused', async ({ client }) => {
    const owner = await seedActor([{ subject: 'all', action: 'manage' }], { level: 0 })
    const created = await client
      .post('/admin/tokens')
      .loginAs(owner.user)
      .withCsrfToken()
      .header('Accept', 'application/json')
      .json({ name: 'تكامل', access: 'read', expiresInDays: 30 })
    created.assertStatus(201)
    const secret = created.body().data.secret as string
    await stop(owner.user.id)
    try {
      const response = await client
        .get('/api/v1/resources/orders')
        .header('Authorization', `Bearer ${secret}`)
      response.assertStatus(401)
      response.assertBodyContains({ error: { code: 'E_SIGN_IN_DISABLED' } })
    } finally {
      await resume(owner.user.id)
    }
  })
})
