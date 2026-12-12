import { test } from '@japa/runner'
import {
  RoleHolders,
  UsersAdmin,
  WorkflowDelegations,
  canSignIn,
  deliverNotificationMail,
  notifyWithTemplate,
} from '../index.js'
import { canView } from '../src/collaboration/shared.js'
import { administrationGuard } from '../src/core/administration_guard.js'
import { diagnosePersonSchema } from '../src/commands/doctor.js'
import { db, setup } from './helpers.js'
import { addUserProfileColumns, seedActor } from './helpers/actors.js'

/** A ResourceService and ActorStore that must not be reached. */
const unreachable = {
  access: async () => {
    throw new Error('a person without sign-in must be refused before access is checked')
  },
}
const noActors = {
  load: async () => {
    throw new Error('a person without sign-in must be refused before the actor is loaded')
  },
}

test.group('Persons without sign-in (ADR 058)', (group) => {
  const holders = new RoleHolders(db)
  let head = 0
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    // 3 holds the role at unit 1.2, 5 at the root unit 1.
    await seedActor({ id: 3 }, { email: 'person@example.test', fullName: 'شخص بلا دخول' })
    await seedActor({ id: 5 }, { email: 'head@example.test', fullName: 'رئيس الجذر' })
    const [role] = await db('roles').insert({ name: 'رئيس', key: 'head' }).returning('id')
    head = Number(role.id)
    await db('user_roles').insert([
      { user_id: 3, role_id: head, org_unit_id: 2 },
      { user_id: 5, role_id: head, org_unit_id: 1 },
    ])
  })

  test('canSignIn reads the row or the model, and a missing column means sign-in', ({ assert }) => {
    assert.isTrue(canSignIn({ disabled_at: null }))
    assert.isTrue(canSignIn({ disabledAt: null, signInEnabled: true }))
    assert.isFalse(canSignIn({ disabled_at: null, sign_in_enabled: false }))
    assert.isFalse(canSignIn({ disabledAt: '2026-12-01', signInEnabled: true }))
    assert.isFalse(canSignIn(null))
  })

  test('before the migration every active user can sign in, as before', async ({ assert }) => {
    const finding = await diagnosePersonSchema(db)
    assert.equal(finding.status, 'warn')
    assert.include(finding.message, '1790000004000_users_sign_in')
    assert.deepEqual(await holders.at('1.2', 'head', { canSignIn: true }), [3])
    const user = await new UsersAdmin(db).get(3)
    assert.equal(user.signIn, 'enabled')
  })

  test('a person without sign-in holds roles but never receives work or mail', async ({
    assert,
  }) => {
    await db.raw(
      'ALTER TABLE users ADD COLUMN password varchar, ADD COLUMN sign_in_enabled boolean NOT NULL DEFAULT true'
    )
    const migrated = await diagnosePersonSchema(db)
    assert.equal(migrated.status, 'pass')
    await db('users').where('id', 3).update({ sign_in_enabled: false, email: null })

    // The summary keeps `email` a string and reports the state.
    const person = await new UsersAdmin(db).get(3)
    assert.equal(person.signIn, 'none')
    assert.equal(person.email, '')

    // Role holders: every holder by default; with canSignIn the next level answers.
    assert.deepEqual(await holders.at('1.2', 'head'), [3])
    assert.deepEqual(await holders.at('1.2', 'head', { canSignIn: true }), [5])
    assert.lengthOf(await holders.of(3, '1.2'), 1)
    assert.deepEqual(await holders.of(3, '1.2', { canSignIn: true }), [])

    // Workflow, assignment and follower recipients are decided by canView.
    assert.isFalse(await canView(db, unreachable, noActors, 'orders', 1, 3))

    // No delegate and no mail.
    const delegates = await new WorkflowDelegations(db).candidates('بلا دخول', 0)
    assert.deepEqual(delegates, [])
    await db('notifications').del()
    await notifyWithTemplate(db, 3, 'assignment.created', { title: 'أ', resource: 'ط', id: 1 })
    const sent: string[] = []
    await deliverNotificationMail(db, async (message) => {
      sent.push(message.to)
    })
    assert.deepEqual(sent, [])
    assert.equal(
      await db('notifications')
        .where('user_id', 3)
        .first()
        .then((row) => row.mail_state),
      'skipped'
    )
  })

  test('a person without sign-in is never an administrator', async ({ assert }) => {
    const [all] = await db('roles').insert({ name: 'مدير', key: 'admin_all' }).returning('id')
    await db('role_rules').insert({ role_id: all.id, subject: 'all', action: 'manage' })
    await db('user_roles').insert([
      { user_id: 5, role_id: all.id, org_unit_id: null },
      { user_id: 3, role_id: all.id, org_unit_id: null },
    ])
    // Removing 5's role leaves only 3, who cannot sign in: the last administrator is gone.
    const error = await db
      .transaction(async (trx) => {
        const verify = await administrationGuard(trx, 1)
        await trx('user_roles').where({ user_id: 5, role_id: all.id }).delete()
        await verify()
      })
      .catch((caught) => caught)
    assert.equal(error.code, 'E_LAST_ADMIN')
  })
})
