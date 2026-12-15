import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import {
  Assignments,
  ImportBatches,
  PrintTemplates,
  RECORD_FEATURES,
  RecordCollaboration,
  ResourceRegistry,
  ResourceService,
  SavedViews,
  createResourceTable,
  defineResource,
  type RecordData,
} from '../index.js'
import { admin, db, setup } from './helpers.js'
import { failure } from './helpers/failure.js'
import { addUserProfileColumns, seedActor } from './helpers/actors.js'

const validator = { validate: async (data: unknown) => data as RecordData }
const fields = {
  title: { type: 'string', label: { ar: 'العنوان', en: 'Title' }, unique: true, sortable: true },
} as const
/** A leave request: comments, its change history, activity and export; nothing else. */
const limited = defineResource({
  name: 'rf_limited',
  label: { ar: 'محدود', en: 'Limited' },
  model: BaseModel,
  scoped: false,
  fields,
  list: ['title'],
  form: ['title'],
  show: ['title'],
  actions: ['view', 'create', 'update'],
  features: ['comments', 'history', 'activity', 'export'],
  validator,
})
/** A unit profile: no record feature at all. */
const bare = defineResource({
  name: 'rf_bare',
  label: { ar: 'بلا مزايا', en: 'Bare' },
  model: BaseModel,
  scoped: false,
  fields,
  list: ['title'],
  form: ['title'],
  show: ['title'],
  actions: ['view', 'create', 'update'],
  features: [],
  validator,
})
/** No `features`: every feature, as before ADR 063. */
const open = defineResource({
  name: 'rf_open',
  label: { ar: 'مفتوح', en: 'Open' },
  model: BaseModel,
  scoped: false,
  fields,
  list: ['title'],
  form: ['title'],
  show: ['title'],
  actions: ['view', 'create', 'update'],
  validator,
})
const registry = new ResourceRegistry().register([
  { name: 'rf', label: { ar: 'مزايا' }, dependsOn: [], resources: [limited, bare, open] },
] as never)
const resources = new ResourceService(db, registry)
const actors = { load: async () => admin }
const collaboration = new RecordCollaboration(db, resources, actors)
const assignments = new Assignments(db, resources, actors)
const prints = new PrintTemplates(db, registry)
const views = new SavedViews(db, registry)
const imports = new ImportBatches(db, registry, resources, actors)
const printOptions = { identity: { name: 'أدولا' }, printedBy: 'مدير النظام' }

const disabled = async (run: () => Promise<unknown>) => {
  const error = await failure(run)
  return `${error.status} ${error.code}`
}
const DISABLED = '404 E_FEATURE_DISABLED'

test.group('Record features (ADR 063)', (group) => {
  const ids: Record<string, number> = {}
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor(admin, { fullName: 'مدير النظام' })
    for (const resource of registry.all()) {
      await createResourceTable(db, resource)
      const saved = await resources.save(resource.name, admin, { title: `أول ${resource.name}` })
      ids[resource.name] = Number(saved.id)
    }
  })

  test('definitions accept known features once and refuse the rest', ({ assert }) => {
    const define = (features: unknown) => () =>
      defineResource({
        name: 'rf_wrong',
        label: { ar: 'خطأ' },
        model: BaseModel,
        scoped: false,
        fields,
        list: ['title'],
        form: ['title'],
        show: ['title'],
        actions: ['view'],
        features: features as never,
        validator,
      })
    assert.throws(define(['comments', 'chat']), /unknown record feature chat/)
    assert.throws(define(['tags', 'tags']), /features lists a feature twice/)
    assert.doesNotThrow(define([...RECORD_FEATURES]))
  })

  test('the description lists the enabled features, every one without a declaration', ({
    assert,
  }) => {
    const limitedDescription = resources.describe('rf_limited', admin)
    assert.deepEqual(limitedDescription.features, ['comments', 'history', 'activity', 'export'])
    assert.isTrue(limitedDescription.exportable)
    const bareDescription = resources.describe('rf_bare', admin)
    assert.deepEqual(bareDescription.features, [])
    assert.isFalse(bareDescription.exportable)
    assert.deepEqual(resources.describe('rf_open', admin).features, [...RECORD_FEATURES])
  })

  test('the panel holds only enabled parts and refuses the disabled ones', async ({ assert }) => {
    const id = ids.rf_limited
    await collaboration.comment('rf_limited', id, admin, { body: 'ملاحظة' })
    await resources.save('rf_limited', admin, { title: 'معدّل' }, id)
    const state = await collaboration.state('rf_limited', id, admin)
    assert.deepEqual(state.features, ['comments', 'history'])
    assert.lengthOf(state.comments, 1)
    assert.isTrue(state.canComment)
    assert.isFalse(state.canTag)
    assert.deepEqual(state.tags, [])
    assert.equal(state.followers, 0)
    // Commenting does not make the author a follower of a resource without `follow`.
    assert.lengthOf(await db('followers').where({ resource: 'rf_limited', record_id: id }), 0)
    assert.isAbove(state.changes.length, 0)

    assert.equal(
      await disabled(() => collaboration.follow('rf_limited', id, admin, true)),
      DISABLED
    )
    assert.equal(
      await disabled(() => collaboration.setTags('rf_limited', id, admin, ['عاجل'])),
      DISABLED
    )
    assert.equal(await disabled(() => collaboration.tagOptions('rf_limited', admin)), DISABLED)
    assert.equal(
      await disabled(() => resources.list('rf_limited', admin, { tag: 'عاجل' })),
      DISABLED
    )

    // Without any panel feature, the panel itself is refused, and so is every action.
    const bareId = ids.rf_bare
    // A comment stored before the feature was removed can be neither edited nor deleted.
    const [old] = await db('comments')
      .insert({ resource: 'rf_bare', record_id: bareId, author_id: admin.id, body: 'قديم' })
      .returning('id')
    assert.equal(
      await disabled(() => collaboration.editComment('rf_bare', bareId, old.id, admin, 'جديد')),
      DISABLED
    )
    assert.equal(
      await disabled(() => collaboration.deleteComment('rf_bare', bareId, old.id, admin)),
      DISABLED
    )
    assert.equal(await disabled(() => collaboration.state('rf_bare', bareId, admin)), DISABLED)
    assert.equal(
      await disabled(() => collaboration.comment('rf_bare', bareId, admin, { body: 'لا' })),
      DISABLED
    )
    assert.equal(
      await disabled(() => collaboration.mentionCandidates('rf_bare', bareId, admin, '')),
      DISABLED
    )
  })

  test('assignments, print, saved views, import and export refuse when not enabled', async ({
    assert,
  }) => {
    const id = ids.rf_limited
    assert.equal(
      await disabled(() =>
        assignments.assign('rf_limited', id, admin, { assigneeId: admin.id, title: 'راجع' })
      ),
      DISABLED
    )
    assert.equal(await disabled(() => assignments.forRecord('rf_limited', id, admin)), DISABLED)
    assert.equal(await disabled(() => prints.available(resources, 'rf_limited', admin)), DISABLED)
    assert.equal(
      await disabled(() => prints.print(resources, 'rf_limited', id, admin, printOptions)),
      DISABLED
    )
    assert.equal(
      await disabled(() =>
        prints.create(
          'rf_limited',
          { key: 'leave', label: { ar: 'إجازة' }, body: '<p></p>' } as never,
          1
        )
      ),
      DISABLED
    )
    assert.equal(
      await disabled(() =>
        views.save('rf_limited', admin, {
          name: 'عرضي',
          query: { sort: 'title', direction: 'desc' },
        })
      ),
      DISABLED
    )
    assert.deepEqual(await views.list('rf_limited', admin), [])
    assert.equal(await disabled(async () => imports.template('rf_limited', admin)), DISABLED)
    assert.equal(await disabled(() => imports.xlsxTemplate('rf_limited', admin)), DISABLED)
    assert.equal(
      await disabled(() =>
        prints.recordPrinted(
          'rf_limited',
          id,
          admin,
          { key: 'default', version: 1 } as never,
          'html'
        )
      ),
      DISABLED
    )
    assert.equal(
      await disabled(() =>
        imports.create('rf_limited', admin, { fileName: 'a.csv', content: 'العنوان\nس' })
      ),
      DISABLED
    )
    assert.equal(await disabled(() => resources.export('rf_bare', admin)), DISABLED)
    assert.equal(await disabled(() => resources.exportXlsx('rf_bare', admin)), DISABLED)
    // The enabled export still works.
    const csv = await resources.export('rf_limited', admin)
    assert.include(csv.content, 'معدّل')
  })

  test('a hidden activity panel still records every write', async ({ assert }) => {
    const id = ids.rf_bare
    await resources.save('rf_bare', admin, { title: 'بلا لوحة' }, id)
    const details = await resources.details('rf_bare', id, admin)
    assert.deepEqual(details.activity, [])
    const page = await resources.record('rf_bare', id, admin)
    assert.deepEqual(page.activity, [])
    assert.equal(await disabled(() => resources.activity('rf_bare', id, admin)), DISABLED)
    const logged = await db('activities').where({ resource: 'rf_bare', record_id: id })
    assert.includeMembers(
      logged.map((row) => row.action),
      ['create', 'update']
    )
  })

  test('a resource without features keeps every one', async ({ assert }) => {
    const id = ids.rf_open
    await collaboration.follow('rf_open', id, admin, true)
    await collaboration.setTags('rf_open', id, admin, ['عاجل'])
    const state = await collaboration.state('rf_open', id, admin)
    assert.deepEqual(state.features, ['comments', 'follow', 'tags', 'history'])
    assert.isTrue(state.following)
    assert.deepEqual(state.tags, ['عاجل'])
    const tagged = await resources.list('rf_open', admin, { tag: 'عاجل' })
    assert.lengthOf(tagged.data, 1)
    await assignments.assign('rf_open', id, admin, { assigneeId: admin.id, title: 'راجع' })
    assert.lengthOf(await assignments.forRecord('rf_open', id, admin), 1)
    assert.isArray(await prints.available(resources, 'rf_open', admin))
    await views.save('rf_open', admin, {
      name: 'عرضي',
      query: { sort: 'title', direction: 'desc' },
    })
    assert.lengthOf(await views.list('rf_open', admin), 1)
    assert.include(imports.template('rf_open', admin).content, 'العنوان')
    const entries = await resources.activity('rf_open', id, admin)
    assert.isAbove(entries.length, 0)
  })
})
