import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import {
  ResourceService,
  ResourceRegistry,
  createResourceTable,
  databaseError,
  defineResource,
} from '../index.js'
import { db, setup, admin } from './helpers.js'

// A parent and the items that reference it through a belongsTo foreign key.
const parent = defineResource({
  name: 'error_parents',
  label: { ar: 'الآباء', en: 'Parents' },
  model: BaseModel,
  scoped: false,
  fields: { name: { type: 'string', required: true, label: { ar: 'الاسم', en: 'Name' } } },
  list: ['name'],
  form: ['name'],
  show: ['name'],
  actions: ['view', 'create', 'update', 'delete'],
})
const item = defineResource({
  name: 'error_items',
  label: { ar: 'العناصر', en: 'Items' },
  model: BaseModel,
  scoped: false,
  fields: {
    name: { type: 'string', required: true, label: { ar: 'الاسم', en: 'Name' } },
    parent: { type: 'belongsTo', resource: 'error_parents', label: { ar: 'الأب', en: 'Parent' } },
  },
  list: ['name', 'parent'],
  form: ['name', 'parent'],
  show: ['name', 'parent'],
  actions: ['view', 'create', 'update', 'delete'],
})
const registry = new ResourceRegistry().register([
  { name: 'family', label: parent.label, dependsOn: [], resources: [parent, item] },
])
const service = new ResourceService(db, registry)

/** The error a database statement raises. */
async function failureOf(work: () => Promise<unknown>) {
  try {
    await work()
  } catch (error) {
    return error
  }
  return undefined
}

test.group('Database errors (#139)', (group) => {
  group.setup(async () => {
    await setup()
    await createResourceTable(db, parent)
    await createResourceTable(db, item)
    await db.schema.dropTableIfExists('error_strict')
    await db.schema.createTable('error_strict', (table) => {
      table.increments('id')
      table.string('name').notNullable().unique()
    })
  })
  group.teardown(async () => {
    await db.schema.dropTableIfExists('error_strict')
    await db.raw('DROP TRIGGER IF EXISTS error_parents_guard ON error_parents')
    await db.raw('DROP FUNCTION IF EXISTS error_parents_guard()')
  })

  test('a foreign key still referenced is told apart from other relation errors', async ({
    assert,
  }) => {
    const owner = await service.save('error_parents', admin, { name: 'hard' })
    await service.save('error_items', admin, { name: 'child', parent: owner.id })
    // A hard delete (application SQL, or a trigger) hits the belongsTo foreign key.
    const caught = await failureOf(() => db('error_parents').where('id', Number(owner.id)).delete())
    const label = (table: string) => (table === 'error_items' ? 'العناصر' : table)
    const referenced = databaseError(caught, label)
    assert.equal(referenced?.status, 409)
    assert.equal(referenced?.code, 'E_HAS_DEPENDENTS')
    assert.include(referenced?.message, 'العناصر')

    const missing = await failureOf(() =>
      db('error_items').insert({ name: 'orphan', parent: 999999, created_by: 1, updated_by: 1 })
    )
    assert.equal(databaseError(missing)?.code, 'E_RELATION')
    assert.equal(databaseError(missing)?.status, 422)
    assert.isUndefined(databaseError(new Error('other')))
  })

  test('PostgreSQL duplicate and not-null failures keep their codes', async ({ assert }) => {
    const duplicate = await failureOf(() =>
      db('error_strict').insert([{ name: 'twin' }, { name: 'twin' }])
    )
    assert.equal(databaseError(duplicate)?.status, 409)
    assert.equal(databaseError(duplicate)?.code, 'E_DUPLICATE')
    const empty = await failureOf(() => db('error_strict').insert({ name: null }))
    assert.equal(databaseError(empty)?.status, 422)
    assert.equal(databaseError(empty)?.code, 'E_NOT_NULL')
  })

  test("a trigger's own foreign-key refusal keeps its message", async ({ assert }) => {
    // An application trigger refuses an orphaning delete with its own words.
    await db.raw(`
      CREATE OR REPLACE FUNCTION error_parents_guard() RETURNS trigger AS $$
      BEGIN
        IF OLD.name = 'guarded' THEN
          RAISE foreign_key_violation USING MESSAGE = 'لا يمكن حذف هذا الأصل لأن له سندات مفتوحة';
        END IF;
        RETURN OLD;
      END
      $$ LANGUAGE plpgsql
    `)
    await db.raw(`
      CREATE TRIGGER error_parents_guard BEFORE DELETE ON error_parents
      FOR EACH ROW EXECUTE FUNCTION error_parents_guard()
    `)
    const guarded = await service.save('error_parents', admin, { name: 'guarded' })
    const caught = await failureOf(() =>
      db('error_parents').where('id', Number(guarded.id)).delete()
    )
    const refusal = databaseError(caught)
    assert.equal(refusal?.status, 422)
    assert.equal(refusal?.code, 'E_RELATION')
    // Only the trigger's words: knex's SQL prefix never reaches the client.
    assert.equal(refusal?.message, 'لا يمكن حذف هذا الأصل لأن له سندات مفتوحة')
    assert.notInclude(refusal?.message, 'error_parents')
  })
})
