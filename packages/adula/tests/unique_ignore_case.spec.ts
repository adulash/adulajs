import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import {
  ImportBatches,
  ResourceRegistry,
  ResourceService,
  alterResourceTable,
  createResourceTable,
  defineResource,
  describeDrift,
  resourceAddition,
  schemaDrift,
} from '../index.js'
import type { RecordData } from '../index.js'
import { fieldSnapshot } from '../src/commands/snapshot.js'
import { inSync } from '../src/database/schema_diff.js'
import { admin, db, setup } from './helpers.js'
import { failure } from './helpers/failure.js'
import { addUserProfileColumns } from './helpers/actors.js'

const passthrough = { validate: async (data: unknown) => data as RecordData }
const label = (ar: string) => ({ ar, en: ar })

const parts = defineResource({
  name: 'ci_parts',
  label: label('القطع'),
  model: BaseModel,
  scoped: false,
  fields: {
    code: { type: 'string', required: true, unique: { ignoreCase: true }, label: label('الرمز') },
    title: { type: 'string', label: label('الاسم') },
  },
  list: ['code', 'title'],
  form: ['code', 'title'],
  show: ['code', 'title'],
  actions: ['view', 'create', 'update', 'delete'],
  validator: passthrough,
})
const registry = new ResourceRegistry().register([
  { name: 'ci', label: label('القطع'), dependsOn: [], resources: [parts] },
])
const service = new ResourceService(db, registry)

test.group('unique: { ignoreCase: true } (#137)', (group) => {
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await createResourceTable(db, parts)
  })

  test('a code differing only by letter case is a 409 duplicate naming the field', async ({
    assert,
  }) => {
    const first = await service.save('ci_parts', admin, { code: 'AB-1', title: 'أول' })
    const duplicate = await failure(() =>
      service.save('ci_parts', admin, { code: 'ab-1', title: 'ثان' })
    )
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.code, 'E_DUPLICATE')
    assert.equal(duplicate.message, 'هذه القيمة مستخدمة في سجل آخر: الرمز')
    // The stored value keeps the letters it was written with.
    const stored = await db('ci_parts').where('id', Number(first.id)).first()
    assert.equal(stored.code, 'AB-1')
    // Updating another record to a case variant is refused the same way.
    const other = await service.save('ci_parts', admin, { code: 'CD-2' })
    const update = await failure(() =>
      service.save('ci_parts', admin, { code: 'Ab-1' }, Number(other.id))
    )
    assert.equal(update.code, 'E_DUPLICATE')
    // A record may change the case of its own code.
    const renamed = await service.save('ci_parts', admin, { code: 'ab-1' }, Number(first.id))
    assert.equal(renamed.code, 'ab-1')
    // Deleted records do not count, as with the exact index.
    await service.transition('ci_parts', Number(other.id), admin, 'delete')
    const again = await service.save('ci_parts', admin, { code: 'cd-2' })
    assert.equal(again.code, 'cd-2')
  })

  test('Arabic text has no case: exact duplicates are refused, other forms are distinct', async ({
    assert,
  }) => {
    await service.save('ci_parts', admin, { code: 'قطعة-أ' })
    const duplicate = await failure(() => service.save('ci_parts', admin, { code: 'قطعة-أ' }))
    assert.equal(duplicate.code, 'E_DUPLICATE')
    // lower() leaves Arabic letters unchanged and folds no hamza or tā' marbūṭa forms.
    const other = await service.save('ci_parts', admin, { code: 'قطعة-ا' })
    assert.equal(other.code, 'قطعة-ا')
  })

  test('the definition shape: an index over lower(column) the doctor sees as in sync', async ({
    assert,
  }) => {
    const index = await db.raw(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'adula_test' AND indexname = 'ci_parts_code_active_ci_unique'`
    )
    assert.match(index.rows[0].indexdef, /lower\(\(code\)::text\)/)
    assert.match(index.rows[0].indexdef, /WHERE \(deleted_at IS NULL\)/)
    assert.isTrue(inSync(await schemaDrift(db, parts)))
    assert.deepEqual(fieldSnapshot(parts.fields.code).unique, { ignoreCase: true })
  })

  test('defineResource accepts ignoreCase on text fields only', ({ assert }) => {
    const define = (field: Record<string, unknown>) =>
      defineResource({
        name: 'ci_invalid',
        label: label('غير صالح'),
        model: BaseModel,
        scoped: false,
        fields: { code: { label: label('الرمز'), ...field } as never },
        list: ['code'],
        form: ['code'],
        show: ['code'],
        actions: ['view'],
      })
    assert.throws(
      () => define({ type: 'integer', unique: { ignoreCase: true } }),
      /unique.ignoreCase applies to string, text, email, url and phone fields only/
    )
    assert.throws(
      () => define({ type: 'string', unique: { ignoreCase: 'yes' } }),
      /unique must be true, false or \{ ignoreCase: boolean \}/
    )
    assert.throws(
      () => define({ type: 'string', unique: { upper: true } }),
      /unique must be true, false or \{ ignoreCase: boolean \}/
    )
    assert.doesNotThrow(() => define({ type: 'phone', unique: { ignoreCase: true } }))
  })

  test('upsert imports match the code without case and refuse case repeats in a file', async ({
    assert,
  }) => {
    const imports = new ImportBatches(db, registry, service, { load: async () => admin })
    const mapping = { 0: 'code', 1: 'title' }
    await service.save('ci_parts', admin, { code: 'IMP-1', title: 'قديم' })
    const upsert = await imports.create('ci_parts', admin, {
      fileName: 'upsert.csv',
      content: 'code,title\nimp-1,محدث\n',
      mode: 'upsert',
      matchField: 'code',
    })
    await imports.start(upsert.id, admin, mapping, { matchField: 'code' })
    const result = await imports.process()
    assert.deepEqual(result, { id: upsert.id, processed: 1, created: 0, updated: 1, failed: 0 })
    const rows = await db('ci_parts').whereRaw('lower(code) = ?', ['imp-1'])
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].title, 'محدث')

    const dry = await imports.create('ci_parts', admin, {
      fileName: 'create.csv',
      content: 'code,title\nNEW-9,أ\nnew-9,ب\n',
      dryRun: true,
    })
    await imports.start(dry.id, admin, mapping)
    await imports.process()
    const { report } = await imports.show(dry.id, admin)
    assert.deepEqual(report[0], { row: 2, ok: true, action: 'create' })
    assert.isFalse(report[1].ok)
    assert.include(String(report[1].message), 'القيمة مكررة في الملف (الصف 2)')
  })
})

test.group('adula:resource:migration adds a case-insensitive index (#137)', (group) => {
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
  })

  test('an existing exact unique field gains lower(column) once case repeats are resolved', async ({
    assert,
  }) => {
    const exact = defineResource({
      ...parts,
      name: 'ci_skus',
      fields: { ...parts.fields, code: { ...parts.fields.code, unique: true } },
    })
    await createResourceTable(db, exact)
    const [kept] = await db('ci_skus')
      .insert({ code: 'SKU-1', created_by: 1, updated_by: 1 })
      .returning('id')
    const [repeat] = await db('ci_skus')
      .insert({ code: 'sku-1', created_by: 1, updated_by: 1 })
      .returning('id')
    const drift = await schemaDrift(db, defineResource({ ...parts, name: 'ci_skus' }))
    assert.include(
      describeDrift(drift),
      'ci_skus: case-insensitive unique index on lower(code) is missing'
    )
    const addition = resourceAddition(parts, drift)
    assert.deepEqual(addition, { uniqueIgnoreCase: ['code'] })

    // Rows that differ only by case stop the migration with the values to resolve.
    await assert.rejects(
      () => db.transaction((trx) => alterResourceTable(trx, 'ci_skus', addition)),
      new RegExp(`sku-1 \\(ids ${kept.id}, ${repeat.id}\\)`)
    )
    await db('ci_skus').where('id', repeat.id).update({ deleted_at: db.fn.now() })
    await db.transaction((trx) => alterResourceTable(trx, 'ci_skus', addition))
    assert.isTrue(inSync(await schemaDrift(db, defineResource({ ...parts, name: 'ci_skus' }))))
    await assert.rejects(
      () => db('ci_skus').insert({ code: 'Sku-1', created_by: 1, updated_by: 1 }),
      /ci_skus_code_active_ci_unique/
    )
  })
})
