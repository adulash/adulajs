import { test } from '@japa/runner'
import { RecordCollaboration, ResourceService } from '../index.js'
import { createFollowerLevelsSchema } from '../src/database/schema.js'
import { admin, db, reader, registry, setup } from './helpers.js'
import { failure } from './helpers/failure.js'
import { addUserProfileColumns, seedActor, viewer as aViewer } from './helpers/actors.js'

/** Reads orders in unit 1.2. */
const viewer = aViewer()
const actors = new Map([admin, reader, viewer].map((actor) => [actor.id, actor]))
const loader = { load: async (id: number) => actors.get(id)! }

// #126: an explicit unfollow survives the user's own comment, and followers choose a level.
test.group('Follow levels (#126)', (group) => {
  let orderId: number
  const service = () => new ResourceService(db, registry)
  const collaboration = () => new RecordCollaboration(db, service(), loader)

  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor(admin, { fullName: 'مدير النظام' })
    await seedActor(reader, { fullName: 'سارة القارئة' })
    await seedActor(viewer, { email: 'viewer@example.test', fullName: 'منى المتابعة' })
    const saved = await service().save('orders', admin, { notes: 'عقد التوريد', orgUnitId: 2 })
    orderId = Number(saved.id)
  })
  group.each.setup(async () => {
    await db('comment_mentions').del()
    await db('notification_deliveries').del()
    await db('notifications').del()
    await db('comments').del()
    await db('followers').del()
  })

  const level = async (userId: number) => {
    const row = await db('followers')
      .where({ resource: 'orders', record_id: orderId, user_id: userId })
      .first('level')
    return row ? String(row.level) : null
  }
  const notices = async (key: string) => {
    const rows = await db('notifications').where('template_key', key).orderBy('id').pluck('user_id')
    return rows.map(Number)
  }

  test('an explicit unfollow survives the author’s own comment', async ({ assert }) => {
    await collaboration().follow('orders', orderId, reader, true)
    await collaboration().follow('orders', orderId, reader, false)
    await collaboration().comment('orders', orderId, reader, { body: 'ملاحظة' })
    const state = await collaboration().state('orders', orderId, reader)
    assert.isFalse(state.following)
    assert.equal(state.followLevel, 'none')
    assert.equal(state.followers, 0)
    assert.equal(await level(reader.id), 'none')
  })

  test('a first comment follows the record; follow: false leaves the author out', async ({
    assert,
  }) => {
    await collaboration().comment('orders', orderId, admin, { body: 'أول تعليق' })
    assert.equal(await level(admin.id), 'all')
    await collaboration().comment('orders', orderId, reader, { body: 'بلا متابعة', follow: false })
    assert.isNull(await level(reader.id))
    const state = await collaboration().state('orders', orderId, reader)
    assert.isFalse(state.following)
    assert.isNull(state.followLevel)
    assert.equal(state.followers, 1)
    // follow: false also leaves an existing level as it is.
    await collaboration().follow('orders', orderId, viewer, 'mentions')
    await collaboration().comment('orders', orderId, viewer, { body: 'نص', follow: false })
    assert.equal(await level(viewer.id), 'mentions')
  })

  test('follow: true re-follows after an unfollow and keeps a mentions level', async ({
    assert,
  }) => {
    await collaboration().follow('orders', orderId, reader, false)
    await collaboration().comment('orders', orderId, reader, {
      body: 'أتابع من جديد',
      follow: true,
    })
    assert.equal(await level(reader.id), 'all')
    const state = await collaboration().state('orders', orderId, reader)
    assert.isTrue(state.following)
    await collaboration().follow('orders', orderId, viewer, 'mentions')
    await collaboration().comment('orders', orderId, viewer, { body: 'نص', follow: true })
    assert.equal(await level(viewer.id), 'mentions')
  })

  test('a malformed follow value is refused', async ({ assert }) => {
    const error = await failure(() =>
      collaboration().comment('orders', orderId, reader, { body: 'نص', follow: 'yes' })
    )
    assert.equal(error.status, 422)
    assert.equal(error.code, 'E_FOLLOW')
    const comments = await db('comments').count('* as count').first()
    assert.equal(Number(comments?.count), 0)
    const unknown = await failure(() =>
      collaboration().follow('orders', orderId, reader, 'loud' as 'all')
    )
    assert.equal(unknown.code, 'E_FOLLOW')
    assert.isNull(await level(reader.id))
  })

  test('a mentions follower hears only the comments that mention them', async ({ assert }) => {
    await collaboration().follow('orders', orderId, viewer, 'mentions')
    await collaboration().follow('orders', orderId, reader, true)
    const state = await collaboration().state('orders', orderId, viewer)
    assert.isTrue(state.following)
    assert.equal(state.followLevel, 'mentions')
    assert.equal(state.followers, 2)

    await collaboration().comment('orders', orderId, admin, { body: 'تعليق عام' })
    assert.deepEqual(await notices('comment.created'), [reader.id])
    await collaboration().comment('orders', orderId, admin, {
      body: 'راجعي هذا',
      mentions: [viewer.id],
    })
    assert.deepEqual(await notices('comment.mentioned'), [viewer.id])
    // The second comment joins the reader's unread notification of the record (#298).
    assert.deepEqual(await notices('comment.created'), [reader.id])
    const grouped = await db('notifications').where('template_key', 'comment.created').first()
    assert.equal(grouped.digest_count, 2)

    // Record changes reach followers of all activity only.
    const listener = collaboration().followerListener('orders', 'orders', 'updated')
    await db.transaction((trx) =>
      listener.handle(
        { id: 'e126', event: listener.event, payload: { id: orderId, actorId: admin.id } },
        trx
      )
    )
    assert.deepEqual(await notices('record.changed'), [reader.id])
  })

  test('the migration keeps existing followers at all and refuses unknown levels', async ({
    assert,
  }) => {
    const trx = await db.transaction()
    try {
      // The table as before the migration, with existing rows; everything is rolled back.
      await trx.raw('ALTER TABLE followers DROP COLUMN level')
      await trx('followers').insert([
        { resource: 'orders', record_id: orderId, user_id: reader.id },
        { resource: 'orders', record_id: orderId, user_id: viewer.id },
      ])
      await createFollowerLevelsSchema(trx)
      assert.deepEqual(await trx('followers').orderBy('user_id').pluck('level'), ['all', 'all'])
      await trx.raw('SAVEPOINT unknown_level')
      const refused = await trx('followers')
        .where('user_id', reader.id)
        .update({ level: 'loud' })
        .then(
          () => false,
          () => true
        )
      assert.isTrue(refused)
      await trx.raw('ROLLBACK TO SAVEPOINT unknown_level')
    } finally {
      await trx.rollback()
    }
    // The rollback restored the table with its level column.
    await collaboration().follow('orders', orderId, reader, 'mentions')
    assert.equal(await level(reader.id), 'mentions')
  })
})
