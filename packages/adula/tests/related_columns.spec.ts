import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import { ResourceRegistry, ResourceService, createResourceTable, defineResource } from '../index.js'
import type { Actor, RecordData, Rule, SerializedRecord } from '../index.js'
import { db, setup } from './helpers.js'
import { failure } from './helpers/failure.js'

// Units from setup(): 1 root, 1.2 a region, 1.3 another region, 1.2.4 a facility in 1.2.
const employee = defineResource({
  name: 'rc_employees',
  label: { ar: 'الموظفون', en: 'Employees' },
  model: BaseModel,
  scoped: true,
  fields: {
    name: { type: 'string', required: true, label: { ar: 'الاسم', en: 'Name' } },
    jobTitle: { type: 'string', label: { ar: 'المسمى الوظيفي', en: 'Job title' } },
    grade: { type: 'string', label: { ar: 'الدرجة', en: 'Grade' } },
    salary: { type: 'money', label: { ar: 'الراتب', en: 'Salary' } },
    notes: { type: 'json', label: { ar: 'ملاحظات', en: 'Notes' } },
    internal: { type: 'string', label: { ar: 'داخلي', en: 'Internal' } },
  },
  title: ['name'],
  list: ['name', 'jobTitle', 'grade', 'salary'],
  form: ['name', 'jobTitle', 'grade', 'salary'],
  show: ['name', 'jobTitle', 'grade', 'salary', 'notes'],
  actions: ['view'],
  validator: { validate: async (data) => data as RecordData },
})
const leave = defineResource({
  name: 'rc_leaves',
  label: { ar: 'الإجازات', en: 'Leaves' },
  model: BaseModel,
  // Leaves are seen across units (a leave calendar); employee files follow the hierarchy.
  scoped: false,
  fields: {
    reason: { type: 'string', label: { ar: 'السبب', en: 'Reason' } },
    employee: {
      type: 'belongsTo',
      resource: 'rc_employees',
      label: { ar: 'الموظف', en: 'Employee' },
    },
  },
  list: ['reason', 'employee', 'employee.jobTitle'],
  form: ['reason', 'employee'],
  show: ['reason', 'employee', 'employee.jobTitle', 'employee.salary'],
  actions: ['view', 'create'],
  validator: { validate: async (data) => data as RecordData },
})
// Inline children may show related columns too: a project lists its assignments inline.
const project = defineResource({
  name: 'rc_projects',
  label: { ar: 'المشاريع', en: 'Projects' },
  model: BaseModel,
  scoped: false,
  fields: {
    title: { type: 'string', label: { ar: 'العنوان', en: 'Title' } },
    assignments: {
      type: 'hasMany',
      resource: 'rc_assignments',
      foreignKey: 'project',
      label: { ar: 'التكليفات', en: 'Assignments' },
    },
  },
  list: ['title'],
  form: ['title'],
  show: ['title', 'assignments'],
  actions: ['view'],
  validator: { validate: async (data) => data as RecordData },
})
const assignment = defineResource({
  name: 'rc_assignments',
  label: { ar: 'التكليفات', en: 'Assignments' },
  model: BaseModel,
  scoped: false,
  fields: {
    project: {
      type: 'belongsTo',
      resource: 'rc_projects',
      label: { ar: 'المشروع', en: 'Project' },
    },
    employee: {
      type: 'belongsTo',
      resource: 'rc_employees',
      label: { ar: 'الموظف', en: 'Employee' },
    },
  },
  list: ['employee', 'employee.jobTitle'],
  form: ['employee'],
  show: ['project', 'employee', 'employee.jobTitle'],
  actions: ['view'],
  validator: { validate: async (data) => data as RecordData },
})
const modules = (resources: unknown[]) =>
  [{ name: 'rc', label: { ar: 'أعمدة' }, dependsOn: [], resources }] as never
const registry = new ResourceRegistry().register(modules([employee, leave, project, assignment]))
const service = new ResourceService(db, registry)

const leaves: Rule = { subject: 'rc_leaves', action: 'view' }
const projects: Rule[] = [
  { subject: 'rc_projects', action: 'view' },
  { subject: 'rc_assignments', action: 'view' },
]
const employees: Rule = { subject: 'rc_employees', action: 'view' }
const manager = (orgPaths: string[], rules: Rule[] = [leaves, employees]): Actor => ({
  id: 2,
  orgPaths,
  permissionLevel: 0,
  rules,
})
const facility = manager(['1.2.4'])
const region = manager(['1.2'])

/** Each leave's reason with its related column value, or «غير متاح» when the key is absent. */
const columns = (rows: SerializedRecord[], key = 'employee.jobTitle') =>
  Object.fromEntries(rows.map((row) => [String(row.reason), key in row ? row[key] : 'غير متاح']))

test.group('Related columns across one belongsTo (ADR 062)', (group) => {
  const ids: Record<string, number> = {}
  group.setup(async () => {
    await setup()
    for (const resource of registry.all()) await createResourceTable(db, resource)
    const base = { created_by: 1, updated_by: 1 }
    for (const [key, unit, grade, deleted] of [
      ['atFacility', 4, 'junior', false],
      ['atRegion', 2, 'senior', false],
      ['elsewhere', 3, 'junior', false],
      ['gone', 4, 'junior', true],
    ] as const) {
      const [row] = await db('rc_employees')
        .insert({
          ...base,
          org_unit_id: unit,
          name: key,
          job_title: `title-${key}`,
          grade,
          salary: 100000,
          deleted_at: deleted ? db.fn.now() : null,
        })
        .returning('id')
      ids[key] = Number(row.id)
    }
    for (const key of ['atFacility', 'atRegion', 'elsewhere', 'gone'])
      await db('rc_leaves').insert({ ...base, reason: key, employee: ids[key] })
    await db('rc_leaves').insert({ ...base, reason: 'unlinked', employee: null })
    const [stored] = await db('rc_projects')
      .insert({ ...base, title: 'p' })
      .returning('id')
    ids.project = Number(stored.id)
    for (const key of ['atFacility', 'elsewhere'])
      await db('rc_assignments').insert({ ...base, project: ids.project, employee: ids[key] })
  })

  test('definitions accept one belongsTo level to a field the target shows', ({ assert }) => {
    const variant = (list: string[], show: string[] = ['reason']) =>
      defineResource({ ...leave, name: 'rc_variant', list, show } as never)
    assert.throws(() => variant(['employee.jobTitle.name']), /one level/)
    assert.throws(() => variant(['reason.length']), /must start with a belongsTo field/)
    assert.throws(
      () => defineResource({ ...leave, name: 'rc_variant', form: ['employee.jobTitle'] } as never),
      /Unknown field: employee\.jobTitle/
    )
    const register = (list: string[]) =>
      new ResourceRegistry().register(modules([employee, variant(list)]))
    assert.throws(() => register(['employee.missing']), /does not show/)
    // The target never serializes `internal`: a related column cannot reach it either.
    assert.throws(() => register(['employee.internal']), /does not show/)
    assert.throws(() => register(['employee.notes']), /cannot show a json field/)
    assert.doesNotThrow(() => register(['employee.grade']))
    // Every other reader of list and show keeps seeing own fields only.
    assert.deepEqual(leave.list, ['reason', 'employee'])
    assert.deepEqual(leave.listColumns, ['reason', 'employee', 'employee.jobTitle'])
  })

  test('managers see the column for the employees under their unit only', async ({ assert }) => {
    const byFacility = await service.list('rc_leaves', facility, { sort: 'id', limit: 100 })
    assert.deepEqual(columns(byFacility.data), {
      atFacility: 'title-atFacility',
      atRegion: 'غير متاح',
      elsewhere: 'غير متاح',
      gone: 'غير متاح',
      unlinked: null,
    })
    const byRegion = await service.list('rc_leaves', region, { sort: 'id', limit: 100 })
    assert.deepEqual(columns(byRegion.data), {
      atFacility: 'title-atFacility',
      atRegion: 'title-atRegion',
      elsewhere: 'غير متاح',
      gone: 'غير متاح',
      unlinked: null,
    })
    // A hidden employee and a deleted one leave exactly the same row shape and payload.
    const row = (reason: string) => byFacility.data.find((entry) => entry.reason === reason)!
    const shape = (entry: SerializedRecord) =>
      Object.keys(entry)
        .filter((key) => !['id', 'reason', 'employee', '_title'].includes(key))
        .sort()
    assert.deepEqual(shape(row('elsewhere')), shape(row('gone')))
    const linked = byFacility.related.employee ?? []
    assert.deepEqual(
      linked.map((entry) => entry.id),
      [ids.atFacility]
    )
  })

  test('rules, relation conditions and field rules on the employee decide', async ({ assert }) => {
    const titles = async (rules: Rule[]) => {
      const page = await service.list('rc_leaves', manager(['1'], rules), { sort: 'id' })
      return columns(page.data)
    }
    // No rule on employees at all: every value is unavailable.
    const none = await titles([leaves])
    assert.isTrue(
      ['atFacility', 'atRegion', 'elsewhere', 'gone'].every((key) => none[key] === 'غير متاح')
    )
    // A conditional row rule on employees narrows the values like the employee list.
    const juniors = await titles([leaves, { ...employees, conditions: { grade: 'junior' } }])
    assert.equal(juniors.atFacility, 'title-atFacility')
    assert.equal(juniors.atRegion, 'غير متاح')
    // A field rule hiding the job title hides the column, conditionally too.
    const hidden = await titles([
      leaves,
      employees,
      { ...employees, fields: ['jobTitle'], conditions: { grade: 'senior' }, inverted: true },
    ])
    assert.equal(hidden.atFacility, 'title-atFacility')
    assert.equal(hidden.atRegion, 'غير متاح')
    // A reader who may not read the link itself sees no value.
    const blind = await titles([
      leaves,
      employees,
      { ...leaves, fields: ['employee'], inverted: true },
    ])
    assert.equal(blind.atFacility, 'غير متاح')
  })

  test('details carry the declared columns, and the description marks them display-only', async ({
    assert,
  }) => {
    const stored = await db('rc_leaves').where('reason', 'atRegion').first('id')
    const leaveId = Number(stored.id)
    const shown = await service.show('rc_leaves', leaveId, region)
    assert.equal(shown.data['employee.jobTitle'], 'title-atRegion')
    // The same value, formatted the same way, as the employee's own details show it.
    const own = await service.show('rc_employees', ids.atRegion, region)
    assert.equal(shown.data['employee.salary'], own.data.salary)
    const hidden = await service.show('rc_leaves', leaveId, facility)
    assert.notProperty(hidden.data, 'employee.jobTitle')
    assert.notProperty(hidden.data, 'employee.salary')

    const description = service.describe('rc_leaves', facility)
    assert.deepEqual(description.list, ['reason', 'employee', 'employee.jobTitle'])
    // Pages order columns by fields: the related column follows its link.
    assert.deepEqual(
      description.fields.map((field) => field.key),
      ['reason', 'employee', 'employee.jobTitle', 'employee.salary']
    )
    const column = description.fields.find((field) => field.key === 'employee.jobTitle')!
    assert.deepEqual(column.relatedColumn, {
      link: 'employee',
      field: 'jobTitle',
      resource: 'rc_employees',
    })
    assert.include(column, { type: 'string', sortable: false, filterable: false })
    assert.notProperty(column, 'required')
    // Not a query key in this release: no sort, filter or search through it.
    const sorted = await failure(() =>
      service.list('rc_leaves', region, { sort: 'employee.jobTitle' })
    )
    assert.equal(sorted.status, 422)
    const filtered = await failure(() =>
      service.list('rc_leaves', region, { filters: { 'employee.jobTitle': 'title-atRegion' } })
    )
    assert.equal(filtered.status, 422)
  })

  test('the values load in one query per relation, whatever the number of rows', async ({
    assert,
  }) => {
    const statements: string[] = []
    const listen = (query: { sql: string }) => statements.push(query.sql)
    db.on('query', listen)
    try {
      await service.list('rc_leaves', region, { sort: 'id', limit: 100 })
    } finally {
      db.off('query', listen)
    }
    assert.lengthOf(
      statements.filter((sql) => /from "rc_employees"/.test(sql)),
      1
    )
  })

  test('exports and inline children show the same values, «غير متاح» included', async ({
    assert,
  }) => {
    const csv = await service.export('rc_leaves', facility, { sort: 'id' })
    const [header, ...lines] = csv.content.slice(1).trim().split(/\r\n/)
    assert.include(header, 'المسمى الوظيفي')
    assert.isTrue(lines.some((line) => line.includes('title-atFacility')))
    assert.isTrue(lines.some((line) => line.includes('غير متاح')))
    assert.isFalse(lines.some((line) => line.includes('title-elsewhere')))
    const xlsx = await service.exportXlsx('rc_leaves', facility, { sort: 'id' })
    assert.isAbove(xlsx.content.length, 0)

    const children = await service.children(
      'rc_projects',
      ids.project,
      manager(['1.2.4'], [...projects, employees])
    )
    assert.deepEqual(
      children.assignments.rows.map((row) =>
        'employee.jobTitle' in row ? row['employee.jobTitle'] : 'غير متاح'
      ),
      ['title-atFacility', 'غير متاح']
    )
  })

  test('a saved record answers with the columns its writer may read, like its details', async ({
    assert,
  }) => {
    const writer = (rules: Rule[] = []) =>
      manager(['1.2'], [leaves, { subject: 'rc_leaves', action: 'create' }, employees, ...rules])
    const saved = await service.save('rc_leaves', writer(), {
      reason: 'saved',
      employee: ids.atRegion,
    })
    assert.equal(saved['employee.jobTitle'], 'title-atRegion')
    const shown = await service.show('rc_leaves', Number(saved.id), writer())
    assert.deepEqual(saved, shown.data)
    // A writer who may not read the employee's job title gets no value back either.
    const hidden = await service.save(
      'rc_leaves',
      writer([{ ...employees, fields: ['jobTitle'], inverted: true }]),
      { reason: 'saved-hidden', employee: ids.atRegion }
    )
    assert.notProperty(hidden, 'employee.jobTitle')
    await db('rc_leaves')
      .whereIn('id', [Number(saved.id), Number(hidden.id)])
      .delete()
  })

  test('a reader who may not read the linked field gets only its label', ({ assert }) => {
    const blind = manager(['1'], [leaves])
    const column = service
      .describe('rc_leaves', blind)
      .fields.find((field) => field.key === 'employee.jobTitle')!
    assert.deepEqual(Object.keys(column).sort(), [
      'filterable',
      'key',
      'label',
      'relatedColumn',
      'sortable',
      'type',
    ])
  })
})
