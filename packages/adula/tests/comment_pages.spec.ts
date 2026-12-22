import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import {
  RecordCollaboration,
  ResourceRegistry,
  ResourceService,
  createResourceTable,
  defineResource,
  type RecordData,
} from '../index.js'
import { admin, db, reader, registry, setup } from './helpers.js'
import { failure } from './helpers/failure.js'
import {
  addUserProfileColumns,
  outsider as anOutsider,
  seedActor,
  viewer as aViewer,
} from './helpers/actors.js'

/** A user of unit 1.3: cannot read the unit 1.2 order. */
const outsider = anOutsider()
const viewer = aViewer()
const actors = new Map([admin, reader, outsider, viewer].map((actor) => [actor.id, actor]))
const loader = { load: async (id: number) => actors.get(id)! }

// #123: a record's comments older than the latest 50 are read page by page with a cursor.
test.group('Older comments page by page (#123)', (group) => {
  let orderId: number
  const service = () => new ResourceService(db, registry)
  const collaboration = () => new RecordCollaboration(db, service(), loader)

  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor(admin, { fullName: 'مدير النظام' })
    await seedActor(reader, { fullName: 'سارة القارئة' })
    await seedActor(outsider, { email: 'outsider@example.test', fullName: 'خالد الخارجي' })
    await seedActor(viewer, { email: 'viewer@example.test', fullName: 'منى المتابعة' })
    const saved = await service().save('orders', admin, { notes: 'عقد طويل النقاش', orgUnitId: 2 })
    orderId = Number(saved.id)
  })
  group.each.setup(async () => {
    await db('comment_mentions').del()
    await db('notification_deliveries').del()
    await db('notifications').del()
    await db('comments').del()
    await db('followers').del()
  })

  /** Adds `count` comments «تعليق 1» … «تعليق n», oldest first; returns their ids. */
  const addComments = async (count: number) => {
    const rows = await db('comments')
      .insert(
        Array.from({ length: count }, (_, index) => ({
          resource: 'orders',
          record_id: orderId,
          author_id: index % 2 ? reader.id : admin.id,
          body: `تعليق ${index + 1}`,
        }))
      )
      .returning('id')
    return rows.map((row) => Number(row.id)).sort((a, b) => a - b)
  }

  test('56 comments read as the latest 50, then the 6 oldest with the cursor', async ({
    assert,
  }) => {
    const ids = await addComments(56)
    const state = await collaboration().state('orders', orderId, reader)
    assert.lengthOf(state.comments, 50)
    assert.isTrue(state.hasMoreComments)
    assert.deepEqual(
      state.comments.map((comment) => comment.id),
      ids.slice(6)
    )
    assert.equal(state.commentsCursor, String(ids[6]))

    const older = await collaboration().comments('orders', orderId, reader, {
      before: state.commentsCursor!,
    })
    // Oldest first, as the state presents them, and nothing older remains.
    assert.deepEqual(
      older.data.map((comment) => comment.body),
      ['تعليق 1', 'تعليق 2', 'تعليق 3', 'تعليق 4', 'تعليق 5', 'تعليق 6']
    )
    assert.isNull(older.nextCursor)
    // Every one of the 56 is read once across the two pages.
    assert.deepEqual(
      [...older.data, ...state.comments].map((comment) => comment.id),
      ids
    )
    // Presented as the state presents them: author, ownership, no edit.
    assert.equal(older.data[0].authorName, 'مدير النظام')
    assert.isFalse(older.data[0].own)
    assert.isTrue(older.data[1].own)
    assert.isNull(older.data[0].editedAt)
  })

  test('a short thread has no cursor', async ({ assert }) => {
    await addComments(3)
    const state = await collaboration().state('orders', orderId, reader)
    assert.lengthOf(state.comments, 3)
    assert.isFalse(state.hasMoreComments)
    assert.isNull(state.commentsCursor)
  })

  test('limit pages through the thread and is clamped to 1..50', async ({ assert }) => {
    const ids = await addComments(56)
    const first = await collaboration().comments('orders', orderId, reader, { limit: 20 })
    assert.deepEqual(
      first.data.map((comment) => comment.id),
      ids.slice(36)
    )
    const second = await collaboration().comments('orders', orderId, reader, {
      before: first.nextCursor!,
      limit: '20',
    })
    assert.deepEqual(
      second.data.map((comment) => comment.id),
      ids.slice(16, 36)
    )
    const third = await collaboration().comments('orders', orderId, reader, {
      before: Number(second.nextCursor),
      limit: 20,
    })
    assert.deepEqual(
      third.data.map((comment) => comment.id),
      ids.slice(0, 16)
    )
    assert.isNull(third.nextCursor)

    const large = await collaboration().comments('orders', orderId, reader, { limit: 500 })
    assert.lengthOf(large.data, 50)
    const small = await collaboration().comments('orders', orderId, reader, { limit: 0 })
    assert.lengthOf(small.data, 1)
    assert.equal(small.data[0].id, ids[55])
    const fallback = await collaboration().comments('orders', orderId, reader, { limit: 'all' })
    assert.lengthOf(fallback.data, 50)
  })

  test('deleted comments are skipped and mentions are presented', async ({ assert }) => {
    const ids = await addComments(56)
    await db('comments').where('id', ids[2]).update({ deleted_at: db.fn.now() })
    await db('comments').where('id', ids[3]).update({ edited_at: db.fn.now() })
    await db('comment_mentions').insert({ comment_id: ids[4], user_id: viewer.id })
    const state = await collaboration().state('orders', orderId, reader)
    // One deletion leaves 55: the latest 50 and the 5 older.
    const older = await collaboration().comments('orders', orderId, reader, {
      before: state.commentsCursor!,
    })
    assert.deepEqual(
      older.data.map((comment) => comment.id),
      [ids[0], ids[1], ids[3], ids[4], ids[5]]
    )
    assert.isNotNull(older.data[2].editedAt)
    assert.deepEqual(older.data[3].mentions, [{ id: viewer.id, name: 'منى المتابعة' }])
  })

  test('a user who cannot read the record is told it does not exist', async ({ assert }) => {
    const ids = await addComments(56)
    const error = await failure(() =>
      collaboration().comments('orders', orderId, outsider, { before: String(ids[6]) })
    )
    assert.equal(error.status, 404)
  })

  test('a malformed cursor is refused', async ({ assert }) => {
    await addComments(2)
    for (const before of ['abc', '-5', '1.5', '0', '9'.repeat(30)]) {
      const error = await failure(() =>
        collaboration().comments('orders', orderId, reader, { before })
      )
      assert.equal(error.status, 422, before)
      assert.equal(error.code, 'E_CURSOR', before)
    }
  })
})

/** A resource with its change history but no comments (ADR 063). */
const quiet = defineResource({
  name: 'cp_quiet',
  label: { ar: 'بلا تعليقات', en: 'No comments' },
  model: BaseModel,
  scoped: false,
  fields: { title: { type: 'string', label: { ar: 'العنوان', en: 'Title' } } },
  list: ['title'],
  form: ['title'],
  show: ['title'],
  actions: ['view', 'create', 'update'],
  features: ['history'],
  validator: { validate: async (data: unknown) => data as RecordData },
})

test.group('Older comments of a resource without comments (#123)', (group) => {
  const quietRegistry = new ResourceRegistry().register([
    { name: 'cp', label: { ar: 'صفحات التعليقات' }, dependsOn: [], resources: [quiet] },
  ] as never)
  const quietService = new ResourceService(db, quietRegistry)
  const quietCollaboration = new RecordCollaboration(db, quietService, loader)
  let recordId: number

  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor(admin, { fullName: 'مدير النظام' })
    await db.schema.dropTableIfExists('cp_quiet')
    await createResourceTable(db, quiet)
    const saved = await quietService.save('cp_quiet', admin, { title: 'سجل بلا تعليقات' })
    recordId = Number(saved.id)
    return () => db.schema.dropTableIfExists('cp_quiet')
  })

  test('comments() is refused with 404 E_FEATURE_DISABLED', async ({ assert }) => {
    const error = await failure(() => quietCollaboration.comments('cp_quiet', recordId, admin))
    assert.equal(error.status, 404)
    assert.equal(error.code, 'E_FEATURE_DISABLED')
    const state = await quietCollaboration.state('cp_quiet', recordId, admin)
    assert.isNull(state.commentsCursor)
    assert.isFalse(state.hasMoreComments)
  })
})
