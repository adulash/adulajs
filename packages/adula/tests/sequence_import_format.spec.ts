import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import {
  ResourceRegistry,
  ResourceService,
  SequencesAdmin,
  createResourceTable,
  defineResource,
  formatSequence,
  sequence,
} from '../index.js'
import type { RecordData } from '../index.js'
import { parseSequence, sequenceYear } from '../src/services/settings.js'
import { admin, db, setup } from './helpers.js'
import { failure } from './helpers/failure.js'
import { addUserProfileColumns } from './helpers/actors.js'

const passthrough = { validate: async (data: unknown) => data as RecordData }
const label = (ar: string) => ({ ar, en: ar })
const TIME_ZONE = 'Asia/Riyadh'
const reason = 'استيراد من النظام السابق'

const invoices = defineResource({
  name: 'sq_invoices',
  label: label('الفواتير'),
  model: BaseModel,
  scoped: false,
  fields: {
    number: {
      type: 'string',
      sequence: 'INV',
      sequenceFormat: 'INV-{YYYY}-{0000}',
      unique: true,
      label: label('الرقم'),
    },
    title: { type: 'string', label: label('البيان') },
  },
  list: ['number', 'title'],
  form: ['title'],
  show: ['number', 'title'],
  actions: ['view', 'create', 'update', 'delete'],
  validator: passthrough,
})
/** A sequence without a unique index: only keepSequenceNumbers can refuse a repeat. */
const receipts = defineResource({
  name: 'sq_receipts',
  label: label('الإيصالات'),
  model: BaseModel,
  scoped: false,
  fields: {
    number: { type: 'string', sequence: 'RCT', label: label('الرقم') },
    title: { type: 'string', label: label('البيان') },
  },
  list: ['number', 'title'],
  form: ['title'],
  show: ['number', 'title'],
  actions: ['view', 'create'],
  validator: passthrough,
})
const registry = new ResourceRegistry().register([
  { name: 'sq', label: label('الفواتير'), dependsOn: [], resources: [invoices, receipts] },
])
const service = new ResourceService(db, registry, { timeZone: TIME_ZONE })
const year = () => sequenceYear({ timeZone: TIME_ZONE })

test.group('Sequence formats (#136)', (group) => {
  group.setup(async () => {
    await setup()
  })

  test('the default format is unchanged and a pattern fills the year and the counter', ({
    assert,
  }) => {
    assert.equal(formatSequence('ORD', 42), 'ORD-000042')
    assert.equal(
      formatSequence('ORD', 7, { format: 'ORD-{YYYY}-{0000}', year: 2026 }),
      'ORD-2026-0007'
    )
    // Numbers longer than the counter keep every digit.
    assert.equal(
      formatSequence('ORD', 12345, { format: 'ORD-{YYYY}-{0000}', year: 2026 }),
      'ORD-2026-12345'
    )
    assert.equal(formatSequence('Q', 3, { format: 'ق/{00}' }), 'ق/03')
    assert.deepEqual(parseSequence('ORD', 'ORD-{YYYY}-{0000}', 'ORD-2026-0007'), {
      counter: 'ORD.2026',
      value: 7n,
    })
    assert.deepEqual(parseSequence('ORD', undefined, 'ORD-000042'), { counter: 'ORD', value: 42n })
    assert.isNull(parseSequence('ORD', 'ORD-{YYYY}-{0000}', 'OLD-17'))
    assert.isNull(parseSequence('ORD', 'ORD-{YYYY}-{0000}', 'ORD-2026-07'))
    // A counter beyond 15 digits is kept as text and never moves the counter.
    assert.isNull(parseSequence('ORD', undefined, 'ORD-1234567890123456'))
    assert.deepEqual(parseSequence('ORD', undefined, 'ORD-123456789012345'), {
      counter: 'ORD',
      value: 123456789012345n,
    })
  })

  test('a yearly counter follows the configured time zone and restarts each year', async ({
    assert,
  }) => {
    const format = 'YR-{YYYY}-{0000}'
    // 22:00 UTC on 31 December is already 1 January in Riyadh.
    const newYear = new Date('2025-12-31T22:00:00Z')
    const oldYear = new Date('2025-12-31T20:00:00Z')
    await db.transaction(async (trx) => {
      assert.equal(
        await sequence(trx, 'YR', { format, timeZone: TIME_ZONE, now: oldYear }),
        'YR-2025-0001'
      )
      assert.equal(
        await sequence(trx, 'YR', { format, timeZone: TIME_ZONE, now: newYear }),
        'YR-2026-0001'
      )
      assert.equal(
        await sequence(trx, 'YR', { format, timeZone: TIME_ZONE, now: newYear }),
        'YR-2026-0002'
      )
      assert.equal(await sequence(trx, 'YR', { format, now: newYear }), 'YR-2025-0002')
    })
    const counters = await db('sequences').whereLike('key', 'YR.%').orderBy('key')
    assert.deepEqual(
      counters.map((row) => [row.key, Number(row.value)]),
      [
        ['YR.2025', 2],
        ['YR.2026', 2],
      ]
    )
  })

  test('definitions refuse invalid formats and conflicting sequences', ({ assert }) => {
    const define = (field: Record<string, unknown>, name = 'sq_invalid') =>
      defineResource({
        name,
        label: label('غير صالح'),
        model: BaseModel,
        scoped: false,
        fields: { number: { type: 'string', label: label('الرقم'), ...field } as never },
        list: ['number'],
        form: [],
        show: ['number'],
        actions: ['view'],
      })
    assert.throws(() => define({ sequenceFormat: 'A-{0000}' }), /sequenceFormat needs sequence/)
    assert.throws(
      () => define({ sequence: 'A', sequenceFormat: 'A-{YYYY}' }),
      /exactly one counter/
    )
    assert.throws(
      () => define({ sequence: 'A', sequenceFormat: 'A-{0000}-{00}' }),
      /exactly one counter/
    )
    assert.throws(
      () => define({ sequence: 'A', sequenceFormat: 'A-{MM}-{0000}' }),
      /unknown token \{MM\}/
    )
    assert.throws(() => define({ sequence: 'A', sequenceFormat: 'A-{0000' }), /unmatched brace/)
    const plain = define({ sequence: 'A' }, 'sq_plain')
    const yearly = define({ sequence: 'A', sequenceFormat: 'A-{YYYY}-{0000}' }, 'sq_yearly')
    assert.throws(
      () =>
        new ResourceRegistry().register([
          { name: 'sqx', label: label('س'), dependsOn: [], resources: [plain, yearly] },
        ]),
      /sequence A has another sequenceFormat in sq_plain.number/
    )
    const counterLike = define({ sequence: 'A.2026' }, 'sq_counter')
    assert.throws(
      () =>
        new ResourceRegistry().register([
          { name: 'sqy', label: label('س'), dependsOn: [], resources: [yearly, counterLike] },
        ]),
      /sequence A.2026 is a yearly counter of sequence A/
    )
  })
})

test.group('Kept sequence numbers (#136)', (group) => {
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await createResourceTable(db, invoices)
    await createResourceTable(db, receipts)
  })

  test('an import keeps OLD-17 and the next user create gets the next pattern value', async ({
    assert,
  }) => {
    // The issue's reproduction: without a reason the value is still refused.
    const refused = await failure(() =>
      service.systemSave('sq_invoices', { number: 'OLD-17' }, undefined, { actorId: admin.id })
    )
    assert.equal(refused.status, 422)
    assert.equal(refused.code, 'E_FIELD_NOT_WRITABLE')

    const imported = await service.systemSave(
      'sq_invoices',
      { number: ' OLD-17 ', title: 'مستورد' },
      undefined,
      { actorId: admin.id, reason }
    )
    assert.equal(imported.number, 'OLD-17')
    const activity = await db('activities')
      .where({ resource: 'sq_invoices', record_id: Number(imported.id) })
      .first()
    assert.exists(activity)

    const created = await service.save('sq_invoices', admin, { title: 'جديد' })
    assert.equal(created.number, `INV-${year()}-0001`)
  })

  test('a kept number in the sequence pattern moves the counter past it', async ({ assert }) => {
    await service.systemSave('sq_invoices', { number: `INV-${year()}-0007` }, undefined, {
      actorId: admin.id,
      reason,
    })
    const next = await service.save('sq_invoices', admin, { title: 'بعد المستورد' })
    assert.equal(next.number, `INV-${year()}-0008`)
    // A kept number below the counter never moves it back.
    await service.systemSave('sq_invoices', { number: `INV-${year()}-0003` }, undefined, {
      actorId: admin.id,
      reason,
    })
    const after = await service.save('sq_invoices', admin, { title: 'التالي' })
    assert.equal(after.number, `INV-${year()}-0009`)
  })

  test('a number another record holds is refused, deleted records included', async ({ assert }) => {
    const duplicate = await failure(() =>
      service.systemSave('sq_invoices', { number: 'OLD-17' }, undefined, {
        actorId: admin.id,
        reason,
      })
    )
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.code, 'E_DUPLICATE')
    assert.equal(duplicate.message, 'هذه القيمة مستخدمة في سجل آخر: الرقم')

    const gone = await service.systemSave('sq_invoices', { number: 'OLD-99' }, undefined, {
      actorId: admin.id,
      reason,
    })
    await service.transition('sq_invoices', Number(gone.id), admin, 'delete')
    const reused = await failure(() =>
      service.systemSave('sq_invoices', { number: 'OLD-99' }, undefined, {
        actorId: admin.id,
        reason,
      })
    )
    assert.equal(reused.code, 'E_DUPLICATE')

    const empty = await failure(() =>
      service.systemSave('sq_invoices', { number: '  ' }, undefined, { actorId: admin.id, reason })
    )
    assert.equal(empty.code, 'E_SEQUENCE_VALUE')
  })

  test('a kept number racing an open create that issued it is refused once that commits', async ({
    assert,
  }) => {
    const first = await service.save('sq_receipts', admin, { title: 'أول' })
    assert.equal(first.number, 'RCT-000001')
    // A user create issues RCT-000002 and stays open, holding the counter row.
    const open = await db.transaction()
    const issued = await service.save('sq_receipts', admin, { title: 'مفتوح' }, undefined, open)
    assert.equal(issued.number, 'RCT-000002')
    let settled = false
    const kept = failure(() =>
      service.systemSave('sq_receipts', { number: 'RCT-000002' }, undefined, {
        actorId: admin.id,
        reason,
      })
    ).finally(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 300))
    // The kept write waits on the counter row instead of checking before the create commits.
    assert.isFalse(settled)
    await open.commit()
    const refused = await kept
    assert.equal(refused.status, 409)
    assert.equal(refused.code, 'E_DUPLICATE')
    const rows = await db('sq_receipts').where('number', 'RCT-000002')
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].title, 'مفتوح')
  })

  test('users still cannot write a sequence field; module code may correct one with a reason', async ({
    assert,
  }) => {
    // A sequence field is not part of the form, so a user write naming it is refused.
    const user = await failure(() =>
      service.save('sq_invoices', admin, { number: 'HAND-1', title: 'يدوي' })
    )
    assert.equal(user.status, 422)
    assert.equal(user.code, 'E_FIELD_NOT_WRITABLE')
    assert.notExists(await db('sq_invoices').where('number', 'HAND-1').first())

    const record = await service.save('sq_invoices', admin, { title: 'للتصحيح' })
    // Resending the stored number is not a change and needs no reason.
    const same = await service.systemSave(
      'sq_invoices',
      { number: record.number, title: 'بلا تغيير' },
      Number(record.id),
      { actorId: admin.id }
    )
    assert.equal(same.number, record.number)
    const corrected = await service.systemSave(
      'sq_invoices',
      { number: 'OLD-18' },
      Number(record.id),
      { actorId: admin.id, reason }
    )
    assert.equal(corrected.number, 'OLD-18')
  })

  test('the numbering screen lists the yearly counter with its next pattern value', async ({
    assert,
  }) => {
    const sequences = new SequencesAdmin(db, registry, { timeZone: TIME_ZONE })
    const rows = await sequences.list()
    const current = rows.find((row) => row.key === `INV.${year()}`)
    assert.exists(current)
    assert.equal(current!.next, `INV-${year()}-0011`)
    assert.deepEqual(current!.fields, [
      { resource: 'sq_invoices', field: 'number', label: 'الرقم' },
    ])
    const moved = await sequences.setNext(admin.id, `INV.${year()}`, 50)
    assert.equal(moved.next, `INV-${year()}-0050`)
    const created = await service.save('sq_invoices', admin, { title: 'بعد الضبط' })
    assert.equal(created.number, `INV-${year()}-0050`)
    const backward = await failure(() => sequences.setNext(admin.id, `INV.${year()}`, 10))
    assert.equal(backward.code, 'E_SEQUENCE_BACKWARD')
    assert.include(backward.message, `INV-${year()}-0050`)
  })
})
