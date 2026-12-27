import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import type { ApiClient } from '@japa/api-client'
import type { Assert } from '@japa/assert'
import type { TestContext } from '@japa/runner/core'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import User from '#models/user'
import { DISABLED_PROVIDERS_KEY } from '#services/social_accounts'
import { configureSignup } from '../helpers/signup.js'
import { setEnv } from '../helpers/fake_ally.js'

const knex = () => db.connection().getWriteClient()
const address = () => `sso-warning-${randomUUID()}@example.test`
const password = 'sso-warning-password-123'

const NO_PROVIDERS = {
  GITHUB_CLIENT_ID: undefined,
  GITHUB_CLIENT_SECRET: undefined,
  GOOGLE_CLIENT_ID: undefined,
  GOOGLE_CLIENT_SECRET: undefined,
  MICROSOFT_CLIENT_ID: undefined,
  MICROSOFT_CLIENT_SECRET: undefined,
  MICROSOFT_TENANT_ID: undefined,
}
const GITHUB_ONLY = {
  ...NO_PROVIDERS,
  GITHUB_CLIENT_ID: 'gh-warning-client',
  GITHUB_CLIENT_SECRET: 'gh-warning-secret',
}

/**
 * ADR 058 §6, R22: the users screen warns when single sign-on can create accounts (signup open
 * and a provider offered) while a person without an e-mail exists, because that person's first
 * sign-in through the provider would create a second user.
 */
test.group('Users screen warns about persons without e-mail under SSO signup', (group) => {
  let admin: User
  group.setup(async () => {
    admin = await User.create({ email: address(), password, fullName: 'مدير تحذير الدخول' })
    const [role] = await knex()('roles')
      .insert({ name: `sso-warning-${randomUUID()}` })
      .returning('id')
    await knex()('role_rules').insert({ role_id: role.id, subject: 'all', action: 'manage' })
    await knex()('user_roles').insert({ role_id: role.id, user_id: admin.id })
  })
  group.each.setup(async () => {
    await limiter.clear(['memory'])
  })

  /** The users page's `ssoPersonWarning` prop, read through Inertia over HTTP. */
  async function warning(client: ApiClient, assert: Assert) {
    const page = await client
      .get('/admin/users')
      .loginAs(admin)
      .header('Accept', 'text/html')
      .withInertia()
    page.assertStatus(200)
    assert.equal(page.body().component, 'admin/users/index')
    return page.body().props.ssoPersonWarning
  }

  /** Adds a person without an e-mail over HTTP; the cleanup gives them one afterwards. */
  async function personWithoutEmail(client: ApiClient, cleanup: TestContext['cleanup']) {
    const created = await client
      .post('/admin/users')
      .loginAs(admin)
      .withCsrfToken()
      .header('Accept', 'application/json')
      .json({ fullName: `شخص دون بريد ${randomUUID()}` })
    created.assertStatus(201)
    const id = Number(created.body().data.id)
    cleanup(async () => {
      await knex()('users').where({ id }).update({ email: address() })
    })
    return id
  }

  test('warns when signup is open, a provider is offered and a person has no e-mail', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(configureSignup(true))
    cleanup(setEnv(GITHUB_ONLY))
    await personWithoutEmail(client, cleanup)
    assert.isTrue(await warning(client, assert))
  })

  test('does not warn while signup is closed', async ({ client, assert, cleanup }) => {
    cleanup(configureSignup(false))
    cleanup(setEnv(GITHUB_ONLY))
    await personWithoutEmail(client, cleanup)
    assert.isFalse(await warning(client, assert))
  })

  test('does not warn when no provider is configured', async ({ client, assert, cleanup }) => {
    cleanup(configureSignup(true))
    cleanup(setEnv(NO_PROVIDERS))
    await personWithoutEmail(client, cleanup)
    assert.isFalse(await warning(client, assert))
  })

  test('does not warn when the only configured provider is switched off', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(configureSignup(true))
    cleanup(setEnv(GITHUB_ONLY))
    await personWithoutEmail(client, cleanup)
    await knex()('settings').insert({
      key: DISABLED_PROVIDERS_KEY,
      scope: 'system',
      scope_id: '0',
      value: JSON.stringify(['github']),
    })
    cleanup(async () => {
      await knex()('settings').where({ key: DISABLED_PROVIDERS_KEY }).delete()
    })
    assert.isFalse(await warning(client, assert))
  })

  test('does not warn when every person has an e-mail', async ({ client, assert, cleanup }) => {
    cleanup(configureSignup(true))
    cleanup(setEnv(GITHUB_ONLY))
    // Other suites leave persons without e-mail in the shared test database: give each a
    // placeholder for this test and restore them afterwards.
    const missing: { id: number; email: string | null }[] = await knex()('users')
      .where((query) => query.whereNull('email').orWhere('email', ''))
      .select('id', 'email')
    for (const row of missing)
      await knex()('users').where({ id: row.id }).update({ email: address() })
    cleanup(async () => {
      for (const row of missing)
        await knex()('users').where({ id: row.id }).update({ email: row.email })
    })
    assert.isFalse(await warning(client, assert))
    // The same state with one person stored without an e-mail warns again.
    await personWithoutEmail(client, cleanup)
    assert.isTrue(await warning(client, assert))
  })
})
