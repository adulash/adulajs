import { test } from '@japa/runner'
import { errors as vineErrors } from '@vinejs/vine'
import {
  ImportBatches,
  ResourceRegistry,
  ResourceService,
  createResourceTable,
  defineResource,
  type DefaultContext,
  type Field,
} from '../index.js'
import { dayStart, resolveBound } from '../src/resource/dynamic.js'
import { calendarDate, addDays } from '../src/workflows/calendar.js'
import { db, setup, admin } from './helpers.js'

// #115: a report is dated today by default and never in the future; its follow-up is never
// in the past and defaults per request; its reference names the user creating it.
const ZONE = 'Asia/Riyadh'
const seen: DefaultContext[] = []
const report = defineResource({
  name: 'dynamic_reports',
  label: { ar: 'البلاغات' },
  scoped: false,
  fields: {
    reportedOn: {
      type: 'date',
      required: true,
      default: 'today',
      max: 'today',
      label: { ar: 'تاريخ البلاغ' },
    },
    followUpOn: {
      type: 'date',
      min: 'today',
      default: (context) => {
        seen.push(context)
        return addDays(context.today, 7)
      },
      label: { ar: 'موعد المتابعة' },
    },
    reference: {
      type: 'string',
      default: async ({ actor }) => `R-${actor.id}`,
      label: { ar: 'المرجع' },
    },
    closedAt: { type: 'datetime', max: 'now', label: { ar: 'وقت الإغلاق' } },
    openedOn: { type: 'date', min: '2020-01-01', max: '2030-12-31', label: { ar: 'الافتتاح' } },
  },
  list: ['reportedOn'],
  form: ['reportedOn', 'followUpOn', 'reference', 'closedAt', 'openedOn'],
  show: ['reportedOn', 'followUpOn', 'reference', 'closedAt', 'openedOn'],
  actions: ['view', 'create', 'update'],
})
// An amended copy is a new record, so its dates meet the relative limits as of today.
const notice = defineResource({
  name: 'dynamic_notices',
  label: { ar: 'الإشعارات' },
  scoped: false,
  submittable: true,
  fields: { dueOn: { type: 'date', min: 'today', label: { ar: 'الاستحقاق' } } },
  list: ['dueOn'],
  form: ['dueOn'],
  show: ['dueOn'],
  actions: ['view', 'create', 'update', 'submit', 'cancel', 'amend'],
})
const registry = new ResourceRegistry().register([
  { name: 'dynamic', label: { ar: 'ديناميكي' }, dependsOn: [], resources: [report, notice] },
])
const service = new ResourceService(db, registry, { timeZone: ZONE })
const today = () => calendarDate(new Date(), ZONE)

/** A date as the refusal message shows it (Arabic, Latin digits, the given calendar). */
const readable = (date: string, calendar = 'gregory') =>
  new Intl.DateTimeFormat(`ar-u-ca-${calendar}-nu-latn`, {
    timeZone: 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(`${date}T00:00:00Z`))

/** The message of a validation failure. */
async function failureMessage(write: () => Promise<unknown>) {
  try {
    await write()
  } catch (error) {
    if (error instanceof vineErrors.E_VALIDATION_ERROR)
      return (error.messages as { message: string }[])[0].message
    throw error
  }
  return undefined
}

/** The `{ field, rule }` pairs of a validation failure, or undefined for any other outcome. */
async function refusal(write: () => Promise<unknown>) {
  try {
    await write()
  } catch (error) {
    if (error instanceof vineErrors.E_VALIDATION_ERROR)
      return (error.messages as { field: string; rule: string }[]).map(({ field, rule }) => ({
        field,
        rule,
      }))
    throw error
  }
  return undefined
}

test.group('Per-request defaults and date limits (#115)', (group) => {
  group.setup(async () => {
    await setup()
    await createResourceTable(db, report)
    await createResourceTable(db, notice)
  })

  test('the create form shows today, the evaluated defaults and the resolved limits', async ({
    assert,
  }) => {
    seen.length = 0
    const editor = await service.editor(report.name, admin)
    assert.deepEqual(editor.defaults, {
      reportedOn: today(),
      followUpOn: addDays(today(), 7),
      reference: 'R-1',
    })
    // The function ran for this request, with the actor and the system's day and zone.
    assert.deepEqual(seen, [{ actor: admin, today: today(), timeZone: ZONE }])
    const field = (key: string) => editor.fields.find((entry) => entry.key === key)!
    assert.include(field('reportedOn'), { max: today() })
    assert.include(field('followUpOn'), { min: today() })
    assert.notProperty(field('followUpOn'), 'default')
    assert.include(field('openedOn'), { min: '2020-01-01', max: '2030-12-31' })
    const closed = field('closedAt') as { max?: string }
    assert.isAtMost(Date.parse(closed.max!), Date.now())
  })

  test('a create applies the defaults and refuses a future date with 422 on the field', async ({
    assert,
  }) => {
    const created = await service.save(report.name, admin, {})
    assert.equal(created.reportedOn, today())
    assert.equal(created.followUpOn, addDays(today(), 7))
    assert.equal(created.reference, 'R-1')
    // The columns carry no default: the day is decided per create, not at migration time.
    const columns = await db('information_schema.columns')
      .where({ table_schema: 'adula_test', table_name: report.name })
      .whereIn('column_name', ['reported_on', 'follow_up_on', 'reference'])
      .pluck('column_default')
    assert.deepEqual(columns, [null, null, null])
    const future = await refusal(() =>
      service.save(report.name, admin, { reportedOn: addDays(today(), 1) })
    )
    assert.deepEqual(future, [{ field: 'reportedOn', rule: 'date.beforeOrEqual' }])
    // The message names the limit as people read it, in the configured calendar.
    const message = await failureMessage(() =>
      service.save(report.name, admin, { reportedOn: addDays(today(), 1) })
    )
    assert.equal(message, `يجب ألا يتجاوز التاريخ ${readable(today())}`)
    const hijriPreferences = {
      calendar: 'islamic-umalqura',
      confirmDialogClose: true,
      pageTransitions: true,
    }
    await db('settings')
      .insert({ key: 'ui.preferences', value: JSON.stringify(hijriPreferences) })
      .onConflict(['key', 'scope', 'scope_id'])
      .merge()
    const hijri = await failureMessage(() =>
      service.save(report.name, admin, { reportedOn: addDays(today(), 1) })
    )
    await db('settings').where({ key: 'ui.preferences' }).delete()
    assert.equal(hijri, `يجب ألا يتجاوز التاريخ ${readable(today(), 'islamic-umalqura')}`)
    // A datetime limit is shown in the system time zone, not as a UTC timestamp.
    const instant = await failureMessage(() =>
      service.save(report.name, admin, { closedAt: '2999-01-01T00:00:00.000Z' })
    )
    assert.notInclude(instant!, 'Z')
    assert.match(instant!, /\d{2}:\d{2}/)
    const past = await refusal(() =>
      service.save(report.name, admin, { followUpOn: addDays(today(), -1) })
    )
    assert.deepEqual(past, [{ field: 'followUpOn', rule: 'date.afterOrEqual' }])
    const later = await refusal(() =>
      service.save(report.name, admin, { closedAt: new Date(Date.now() + 3_600_000).toISOString() })
    )
    assert.deepEqual(later, [{ field: 'closedAt', rule: 'date.beforeOrEqual' }])
    // Static limits are refused the same way.
    const early = await refusal(() => service.save(report.name, admin, { openedOn: '2019-12-31' }))
    assert.deepEqual(early, [{ field: 'openedOn', rule: 'date.afterOrEqual' }])
    // Module code brings dates as they were (2.5.0 decision).
    const system = await service.systemSave(
      report.name,
      { followUpOn: '2020-01-01', openedOn: '2019-12-31' },
      undefined,
      { actorId: 1 }
    )
    assert.include(system, { followUpOn: '2020-01-01', openedOn: '2019-12-31' })
  })

  test('an unchanged value outside a relative limit never blocks an edit', async ({ assert }) => {
    const created = await service.save(report.name, admin, {})
    const id = Number(created.id)
    // The follow-up day has passed since the record was created.
    const passed = addDays(today(), -3)
    await db(report.name).where('id', id).update({ follow_up_on: passed })
    const saved = await service.save(
      report.name,
      admin,
      { reportedOn: created.reportedOn, followUpOn: passed, reference: 'R-محدث' },
      id
    )
    assert.equal(saved.followUpOn, passed)
    assert.equal(saved.reference, 'R-محدث')
    const moved = await refusal(() =>
      service.save(report.name, admin, { followUpOn: addDays(today(), -2) }, id)
    )
    assert.deepEqual(moved, [{ field: 'followUpOn', rule: 'date.afterOrEqual' }])
  })

  test('an import keeps a historical date outside the limits', async ({ assert }) => {
    const imports = new ImportBatches(db, registry, service, { load: async () => admin })
    const batch = await imports.create(report.name, admin, {
      fileName: 'reports.csv',
      content:
        'المرجع,تاريخ البلاغ,موعد المتابعة,الافتتاح\nفاتورة قديمة,2019-12-30,2020-01-01,2019-12-31\n',
    })
    assert.deepEqual(batch.mapping, {
      0: 'reference',
      1: 'reportedOn',
      2: 'followUpOn',
      3: 'openedOn',
    })
    await imports.start(batch.id, admin, batch.mapping)
    const result = await imports.process()
    assert.include(result, { created: 1, failed: 0 })
    const imported = await db(report.name).where('reference', 'فاتورة قديمة').first()
    assert.exists(imported)
    // A user's own save right after is still limited.
    const refused = await refusal(() =>
      service.save(report.name, admin, { followUpOn: '2020-01-01' })
    )
    assert.deepEqual(refused, [{ field: 'followUpOn', rule: 'date.afterOrEqual' }])
  })

  test('amending a cancelled document refuses a date a relative limit now excludes', async ({
    assert,
  }) => {
    const cancelledOn = async (dueOn: string) => {
      const draft = await service.save(notice.name, admin, { dueOn: addDays(today(), 1) })
      const id = Number(draft.id)
      const submitted = await service.transition(notice.name, id, admin, 'submit', draft.version)
      await service.transition(notice.name, id, admin, 'cancel', submitted.version)
      await db(notice.name).where('id', id).update({ due_on: dueOn })
      return id
    }
    const future = await cancelledOn(addDays(today(), 3))
    const copy = await service.amend(notice.name, future, admin)
    assert.equal(copy.dueOn, addDays(today(), 3))
    const passed = await cancelledOn(addDays(today(), -1))
    const refused = await refusal(() => service.amend(notice.name, passed, admin))
    assert.deepEqual(refused, [{ field: 'dueOn', rule: 'date.afterOrEqual' }])
    assert.lengthOf(await db(notice.name).where('amended_from_id', passed).select('id'), 0)
  })

  test('a datetime "today" spans the system day', ({ assert }) => {
    const now = new Date('2026-03-10T12:00:00.000Z')
    const day = { type: 'datetime', min: 'today', max: 'today', label: { ar: 'وقت' } } as Field
    assert.equal(resolveBound(day, 'min', { timeZone: ZONE, now }), '2026-03-09T21:00:00.000Z')
    assert.equal(resolveBound(day, 'max', { timeZone: ZONE, now }), '2026-03-10T20:59:59.999Z')
    // A day that starts on standard time and ends on daylight time (New York, 8 March 2026).
    assert.equal(dayStart('2026-03-08', 'America/New_York'), '2026-03-08T05:00:00.000Z')
    assert.equal(dayStart('2026-03-09', 'America/New_York'), '2026-03-09T04:00:00.000Z')
    // Just after midnight in Riyadh it is already the next day there, not yet in UTC.
    const early = new Date('2026-03-09T21:30:00.000Z')
    const date = { type: 'date', max: 'today', label: { ar: 'يوم' } } as Field
    assert.equal(resolveBound(date, 'max', { timeZone: ZONE, now: early }), '2026-03-10')
    assert.equal(resolveBound(date, 'max', { timeZone: 'UTC', now: early }), '2026-03-09')
  })

  test('limits and defaults are checked when the definition is built', ({ assert }) => {
    const define = (field: Record<string, unknown>) =>
      defineResource({
        name: 'dynamic_checks',
        label: { ar: 'فحص' },
        scoped: false,
        fields: { value: { label: { ar: 'قيمة' }, ...field } as Field },
        list: ['value'],
        form: ['value'],
        show: ['value'],
        actions: ['view'],
      })
    assert.throws(() => define({ type: 'date', max: 'tomorrow' }), /max must be a canonical date/)
    assert.throws(() => define({ type: 'date', min: 'now' }), /min must be a canonical date/)
    assert.throws(
      () => define({ type: 'datetime', max: '2026-01-01' }),
      /max must be a canonical datetime/
    )
    assert.throws(
      () => define({ type: 'date', min: '2026-02-01', max: '2026-01-01' }),
      /min is after max/
    )
    assert.throws(
      () => define({ type: 'date', default: '2019-01-01', min: '2020-01-01' }),
      /the default is outside min and max/
    )
    assert.throws(() => define({ type: 'datetime', default: 'today' }), /canonical datetime/)
    assert.throws(() => define({ type: 'json', default: () => ({}) }), /cannot declare a default/)
    assert.doesNotThrow(() => define({ type: 'datetime', min: 'today', max: 'now' }))
    // 'today' is only a token on date fields; elsewhere it is an ordinary text default.
    assert.doesNotThrow(() => define({ type: 'string', default: 'today' }))
  })
})
