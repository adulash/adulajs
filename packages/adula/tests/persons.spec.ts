import { test } from '@japa/runner'
import { UsersAdmin } from '../index.js'
import { db, setup } from './helpers.js'
import { addUserProfileColumns } from './helpers/actors.js'
import { failure } from './helpers/failure.js'

/** The person columns of ADR 058 §8, as the starter migration leaves them. */
async function migrateUsers() {
  await db.raw(
    'ALTER TABLE users ADD COLUMN password varchar, ADD COLUMN sign_in_enabled boolean NOT NULL DEFAULT true, ADD COLUMN created_at timestamptz, ADD COLUMN updated_at timestamptz'
  )
  // Existing accounts already have a password; the check then holds for every row.
  await db('users').update({ password: 'hash' })
  await db.raw(
    'ALTER TABLE users ADD CONSTRAINT users_sign_in_credentials CHECK (NOT sign_in_enabled OR (email IS NOT NULL AND password IS NOT NULL))'
  )
}

test.group('Persons and sign-in activation (ADR 058 §2, §5)', (group) => {
  const users = new UsersAdmin(db)
  let administrator = 0
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    // The kit's user_invitations table, with the person column of migration 0059.
    await db.schema.createTable('user_invitations', (t) => {
      t.increments('id')
      t.string('email', 254).notNullable().unique()
      t.string('full_name', 120).notNullable()
      t.string('token_hash', 64).notNullable().unique()
      t.integer('invited_by').references('id').inTable('users')
      t.timestamp('expires_at', { useTz: true }).notNullable()
      t.timestamp('accepted_at', { useTz: true }).nullable()
      t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(db.fn.now())
      t.integer('user_id').nullable().references('id').inTable('users').onDelete('CASCADE')
    })
    await db.raw("SELECT setval(pg_get_serial_sequence('users','id'), 100)")
    const [role] = await db('roles').insert({ name: 'مدير' }).returning('id')
    administrator = Number(role.id)
    await db('role_rules').insert({ role_id: administrator, subject: 'all', action: 'manage' })
    await db('user_roles').insert({ user_id: 1, role_id: administrator })
  })

  test('adding a person needs the users migration, then core.users create', async ({ assert }) => {
    const before = await failure(() => users.createPerson(1, { fullName: 'سلمى' }))
    assert.equal(before.code, 'E_PERSON_MIGRATION')
    assert.include(before.message, '1790000004000_users_sign_in')
    await migrateUsers()
    // A user without the create grant is refused; core.users create given deployment-wide works.
    assert.isFalse(await users.canCreatePerson(2))
    assert.equal(
      await failure(() => users.createPerson(2, { fullName: 'أ' })).then((value) => value.code),
      'E_FORBIDDEN'
    )
    const [creator] = await db('roles').insert({ name: 'منشئ' }).returning('id')
    await db('role_rules').insert({ role_id: creator.id, subject: 'core.users', action: 'create' })
    const [unit] = await db('user_roles')
      .insert({ user_id: 2, role_id: creator.id, org_unit_id: 2 })
      .returning('id')
    // A grant at one unit never adds people to the whole deployment.
    assert.isFalse(await users.canCreatePerson(2))
    await db('user_roles').where('id', unit.id).update({ org_unit_id: null })
    assert.isTrue(await users.canCreatePerson(2))
  })

  test('a person has a name, an optional unique e-mail and no sign-in', async ({ assert }) => {
    const id = await users.createPerson(1, { fullName: '  سلمى الأحمد ', email: '' })
    const row = await db('users').where('id', id).first()
    assert.equal(row.full_name, 'سلمى الأحمد')
    assert.isNull(row.email)
    assert.isNull(row.password)
    assert.isFalse(row.sign_in_enabled)
    const person = await users.get(id)
    assert.equal(person.signIn, 'none')
    assert.equal(person.email, '')
    const withEmail = await users.createPerson(1, {
      fullName: 'خالد',
      email: 'Khalid@Example.test',
    })
    assert.equal(await users.get(withEmail).then((value) => value.email), 'khalid@example.test')
    const taken = await failure(() =>
      users.createPerson(1, { fullName: 'نسخة', email: 'KHALID@example.test' })
    )
    assert.equal(taken.status, 409)
    assert.equal(taken.code, 'E_USER_EXISTS')
    for (const input of [{ fullName: ' ' }, { fullName: 'س', email: 'not-an-address' }])
      assert.equal(
        await failure(() => users.createPerson(1, input)).then((value) => value.code),
        'E_PERSON_INPUT'
      )
    // Persons take part like anyone: a unit and a role at a unit.
    await users.assignOrgUnit(1, id, 2)
    const [clerk] = await db('roles').insert({ name: 'موظف' }).returning('id')
    await users.assignRole(1, id, Number(clerk.id), 2)
    const joined = await users.get(id)
    assert.lengthOf(joined.orgUnits, 1)
    assert.lengthOf(joined.roles, 1)
    // A live invitation naming the person shows them as invited.
    await db('user_invitations').insert({
      email: 'salma@example.test',
      full_name: 'سلمى الأحمد',
      token_hash: 'a'.repeat(64),
      expires_at: new Date(Date.now() + 3600_000),
      user_id: id,
    })
    assert.equal(await users.get(id).then((value) => value.signIn), 'invited')
    const logged = await db('activities').where({
      resource: 'core.users',
      record_id: id,
      action: 'person_created',
    })
    assert.lengthOf(logged, 1)
    // Stopping a person who has no sign-in ends the pending invitation and nothing else.
    await users.stopSignIn(1, id)
    assert.equal(await users.get(id).then((value) => value.signIn), 'none')
    assert.lengthOf(await db('user_invitations').where('user_id', id), 0)
  })

  test('stop sign-in keeps units and roles, refuses self and the last administrator', async ({
    assert,
  }) => {
    await db('users').insert({
      id: 7,
      email: 'worker@example.test',
      full_name: 'عامل',
      password: 'hash',
    })
    await users.assignOrgUnit(1, 7, 2)
    const [clerk] = await db('roles').insert({ name: 'كاتب' }).returning('id')
    await users.assignRole(1, 7, Number(clerk.id), null)
    await users.stopSignIn(1, 7)
    const stopped = await users.get(7)
    assert.equal(stopped.signIn, 'none')
    assert.lengthOf(stopped.orgUnits, 1)
    assert.lengthOf(stopped.roles, 1)
    assert.isNull(stopped.disabledAt)
    assert.lengthOf(await db('activities').where({ record_id: 7, action: 'sign_in_stopped' }), 1)
    const self = await failure(() => users.stopSignIn(1, 1))
    assert.equal(self.code, 'E_SELF_SIGN_IN')
    // User 2 is not an administrator; stopping 1, the only one, would leave none.
    const last = await failure(() => users.stopSignIn(2, 1))
    assert.equal(last.code, 'E_LAST_ADMIN')
    assert.isTrue(
      await db('users')
        .where('id', 1)
        .first()
        .then((value) => value.sign_in_enabled)
    )
  })
})
