import { test } from '@japa/runner'
import { RecordCollaboration, ResourceService } from '../index.js'
import { tagKey, tagName } from '../src/collaboration/tag_key.js'
import { createTagKeysSchema } from '../src/database/schema.js'
import { admin, db, reader, registry, setup } from './helpers.js'
import { failure } from './helpers/failure.js'

test.group('Tag names and keys (#121)', () => {
  test('names drop Arabic marks and tatweel, keys also fold case and alef forms', ({ assert }) => {
    assert.equal(tagName('مُرَاجَعَة'), 'مراجعة')
    assert.equal(tagName('  مراجـــعة   إدارة '), 'مراجعة إدارة')
    // Decomposed alef with hamza below composes (NFC) before marks are dropped.
    assert.equal(tagName('\u0627\u0655دارة'), 'إدارة')
    assert.equal(tagKey('Case A'), tagKey('case a'))
    assert.equal(tagKey('إدارة'), tagKey('ادارة'))
    assert.equal(tagKey('أمن'), 'امن')
    assert.equal(tagKey('آمن'), 'امن')
    assert.equal(tagKey('ٱلإدارة'), 'الادارة')
    // Different words stay different tags.
    assert.notEqual(tagKey('على'), tagKey('علي'))
    assert.notEqual(tagKey('مراجعة'), tagKey('مراجعه'))
  })
})

test.group('Tags compare on a normalized key (#121)', (group) => {
  const service = () => new ResourceService(db, registry)
  const actors = new Map([admin, reader].map((actor) => [actor.id, actor]))
  const collaboration = () =>
    new RecordCollaboration(db, service(), { load: async (id) => actors.get(id)! })
  let first: number
  let second: number

  group.setup(async () => {
    await setup()
    const one = await service().save('orders', admin, { notes: 'أول', orgUnitId: 2 })
    const two = await service().save('orders', admin, { notes: 'ثان', orgUnitId: 2 })
    first = Number(one.id)
    second = Number(two.id)
  })
  group.each.setup(async () => {
    await db('taggables').del()
    await db('tags').del()
  })

  test('a tag typed with harakat is accepted and stored without them', async ({ assert }) => {
    const tags = await collaboration().setTags('orders', first, reader, ['مُرَاجَعَة'])
    assert.deepEqual(tags, ['مراجعة'])
    assert.deepEqual(await db('tags').pluck('name'), ['مراجعة'])
    const invalid = await failure(() =>
      collaboration().setTags('orders', first, reader, ['<script>'])
    )
    assert.equal(invalid.code, 'E_TAGS')
    const marksOnly = await failure(() => collaboration().setTags('orders', first, reader, ['َ']))
    assert.equal(marksOnly.code, 'E_TAGS')
  })

  test('case variants in one save are one tag in the first spelling', async ({ assert }) => {
    const tags = await collaboration().setTags('orders', first, reader, ['Case A', 'case a'])
    assert.deepEqual(tags, ['Case A'])
    assert.deepEqual(await db('tags').pluck('name'), ['Case A'])
    // A later spelling reuses the tag and keeps the first spelling.
    assert.deepEqual(await collaboration().setTags('orders', second, reader, ['CASE A']), [
      'Case A',
    ])
    assert.lengthOf(await db('tags').select('id'), 1)
  })

  test('hamza variants on two records are one tag, found by either spelling', async ({
    assert,
  }) => {
    await collaboration().setTags('orders', first, reader, ['إدارة'])
    await collaboration().setTags('orders', second, reader, ['ادارة'])
    assert.deepEqual(await collaboration().tags('orders', second), ['إدارة'])
    const ids = await db('taggables').whereIn('record_id', [first, second]).pluck('tag_id')
    assert.lengthOf(ids, 2)
    assert.equal(ids[0], ids[1])
    for (const spelling of ['ادارة', 'إدارة', 'إِدَارَة']) {
      const listed = await service().list('orders', admin, { tag: spelling })
      assert.sameMembers(
        listed.data.map((row) => Number(row.id)),
        [first, second]
      )
    }
    assert.deepEqual(await collaboration().tagOptions('orders', admin), ['إدارة'])
  })

  test('simultaneous saves of one new tag on different records share one tag', async ({
    assert,
  }) => {
    const records: number[] = []
    for (let index = 0; index < 8; index++) {
      const saved = await service().save('orders', admin, {
        notes: `متزامن ${index}`,
        orgUnitId: 2,
      })
      records.push(Number(saved.id))
    }
    // Each round races eight first saves of a tag nobody has used yet.
    for (let round = 0; round < 10; round++) {
      const spellings = [`Urgent ${round}`, `urgent ${round}`, `URGENT ${round}`]
      const saved = await Promise.all(
        records.map((record, index) =>
          collaboration().setTags('orders', record, reader, [
            spellings[index % 3],
            `مُرَاجَعَة ${round}`,
          ])
        )
      )
      for (const tags of saved) assert.deepEqual(tags, saved[0])
    }
    const [{ count: tags }] = await db('tags').count('* as count')
    assert.equal(Number(tags), 20)
    const [{ count }] = await db('taggables').whereIn('record_id', records).count('* as count')
    assert.equal(Number(count), records.length * 2)
  })

  test('the migration merges existing variant tags without losing records', async ({ assert }) => {
    // Tags as they were before keys: one row per spelling.
    await db.raw('ALTER TABLE tags DROP COLUMN key')
    await db.raw('ALTER TABLE tags ADD CONSTRAINT tags_name_unique UNIQUE (name)')
    const [oldest, hamza, upper, tatweel, other] = await db('tags')
      .insert([
        { name: 'ادارة' },
        { name: 'إدارة' },
        { name: 'VIP' },
        { name: 'إدارــة' },
        { name: 'vip-list' },
      ])
      .returning('id')
      .then((rows) => rows.map((row) => Number(row.id)))
    const [vip, tatweelOnly] = await db('tags')
      .insert([{ name: 'vip' }, { name: 'ـ' }])
      .returning('id')
      .then((rows) => rows.map((row) => Number(row.id)))
    await db('taggables').insert([
      { tag_id: oldest, resource: 'orders', record_id: first },
      // The same record under a second spelling: merges into one row.
      { tag_id: hamza, resource: 'orders', record_id: first },
      { tag_id: tatweel, resource: 'orders', record_id: second },
      { tag_id: vip, resource: 'orders', record_id: first },
      { tag_id: upper, resource: 'orders', record_id: second },
      { tag_id: other, resource: 'orders', record_id: second },
      // The old pattern accepted a tag of tatweel alone; it stays reachable by its spelling.
      { tag_id: tatweelOnly, resource: 'orders', record_id: first },
    ])

    await createTagKeysSchema(db)

    const tags = await db('tags').orderBy('id').select('id', 'name', 'key')
    assert.deepEqual(
      tags.map((row) => [row.id, row.name, row.key]),
      [
        [oldest, 'ادارة', 'ادارة'],
        [upper, 'VIP', 'vip'],
        [other, 'vip-list', 'vip-list'],
        [tatweelOnly, 'ـ', 'ـ'],
      ]
    )
    const links = await db('taggables')
      .orderBy(['tag_id', 'record_id'])
      .select('tag_id', 'record_id')
    assert.deepEqual(
      links.map((row) => [row.tag_id, row.record_id]),
      [
        [oldest, first],
        [oldest, second],
        [upper, first],
        [upper, second],
        [other, second],
        [tatweelOnly, first],
      ]
    )
    const found = await service().list('orders', admin, { tag: 'ـ' })
    assert.deepEqual(
      found.data.map((row) => Number(row.id)),
      [first]
    )
    // Only the key index keeps tags unique, so concurrent saves never fail on the name.
    const unique = await db('pg_indexes')
      .where({ schemaname: 'adula_test', tablename: 'tags' })
      .whereILike('indexdef', '%UNIQUE%')
      .whereNot('indexname', 'tags_pkey')
      .pluck('indexname')
    assert.deepEqual(unique, ['tags_key_unique'])
    const column = await db('information_schema.columns')
      .where({ table_name: 'tags', column_name: 'key', table_schema: 'adula_test' })
      .first('is_nullable')
    assert.equal(column.is_nullable, 'NO')
    // New saves use the merged tag.
    assert.deepEqual(await collaboration().setTags('orders', first, reader, ['إِدَارَة']), [
      'ادارة',
    ])
  })
})
