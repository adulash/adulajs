import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import { ResourceRegistry, ResourceService, createResourceTable, defineResource } from '../index.js'
import type { Actor, RecordData } from '../index.js'
import { db, setup } from './helpers.js'

/**
 * The generated search_vector keeps the columns the table was created with: a later release
 * that stops searching a field (and hides it) does not rebuild it. Search must then match only
 * the fields the current definition searches, never the stale column.
 */
const definition = (noteSearchable: boolean) =>
  defineResource({
    name: 'drift_notes',
    label: { ar: 'ملاحظات', en: 'Notes' },
    model: BaseModel,
    scoped: false,
    fields: {
      title: { type: 'string', searchable: true, label: { ar: 'العنوان', en: 'Title' } },
      note: noteSearchable
        ? { type: 'text', searchable: true, label: { ar: 'ملاحظة', en: 'Note' } }
        : { type: 'text', permissionLevel: 1, label: { ar: 'ملاحظة', en: 'Note' } },
    },
    list: ['title', 'note'],
    form: ['title', 'note'],
    show: ['title', 'note'],
    actions: ['view'],
    validator: { validate: async (data) => data as RecordData },
  })
const modules = (resource: ReturnType<typeof definition>) =>
  [{ name: 'drift', label: { ar: 'انحراف' }, dependsOn: [], resources: [resource] }] as never

const reader: Actor = {
  id: 2,
  orgPaths: ['1'],
  permissionLevel: 0,
  rules: [{ subject: 'drift_notes', action: 'view' }],
}

test.group('Search after a field stops being searchable', (group) => {
  group.setup(async () => {
    await setup()
    // Created by the first release, when the note was searchable.
    await createResourceTable(db, definition(true))
    await db('drift_notes').insert([
      { title: 'alpha', note: 'confidential-merger', created_by: 1, updated_by: 1 },
      { title: 'beta', note: 'routine', created_by: 1, updated_by: 1 },
    ])
  })

  test('a hidden, no longer searchable field is not matched by search', async ({ assert }) => {
    // The current release searches only the title and hides the note below level 1.
    const service = new ResourceService(
      db,
      new ResourceRegistry().register(modules(definition(false)))
    )
    const titles = async (search: string) => {
      const page = await service.list('drift_notes', reader, { search, sort: 'id' })
      return page.data.map((row) => row.title)
    }
    assert.deepEqual(await titles('alpha'), ['alpha'])
    // The stale vector still holds the note; the list must not reveal which row contains it.
    assert.deepEqual(await titles('confidential'), [])
    assert.deepEqual(await titles('confidential-merger'), [])
    // Search follows the current definition for every reader, a level-1 reader included.
    const senior = await service.list(
      'drift_notes',
      { ...reader, permissionLevel: 1 },
      {
        search: 'confidential',
      }
    )
    assert.lengthOf(senior.data, 0)
  })
})
