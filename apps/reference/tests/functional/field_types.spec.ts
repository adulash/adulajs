import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import type { ApiRequest } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/**
 * The suppliers fixture declares every 2.2 field type and no validator (ADR 045): the
 * HTTP API validates through the definition, stores canonical values and reads them back.
 */
test.group('Field types through the HTTP API', (group) => {
  const knex = () => db.connection().getWriteClient()
  const asJson = (request: ApiRequest) =>
    request.withCsrfToken().header('Accept', 'application/json')
  let admin: UiActor
  let outsider: UiActor
  let local: { id: number; name: string }
  let foreign: { id: number; name: string }
  let sequence = 0
  // Codes are unique per organization unit, and seedActor gives every run fresh units, so
  // a per-run counter never collides, even on a reused database (a clock-derived code
  // wraps and can repeat within one run).
  const code = () => {
    if (++sequence > 9999) throw new Error('The SUP-#### pattern allows 9999 codes per run')
    return `SUP-${String(sequence).padStart(4, '0')}`
  }

  group.setup(async () => {
    admin = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'مدير الموردين' })
    // Works in its own unit only: categories of the administrator's unit are out of reach.
    outsider = await seedActor([
      { subject: 'suppliers', action: 'view' },
      { subject: 'suppliers', action: 'create' },
      { subject: 'supply_categories', action: 'view' },
    ])
    const category = async (orgUnitId: number, name: string) => {
      const [row] = await knex()('supply_categories')
        .insert({
          name,
          org_unit_id: orgUnitId,
          created_by: admin.user.id,
          updated_by: admin.user.id,
        })
        .returning(['id', 'name'])
      return { id: Number(row.id), name: String(row.name) }
    }
    local = await category(admin.orgUnitId, `مواد خام ${randomUUID().slice(0, 6)}`)
    foreign = await category(outsider.orgUnitId, `خدمات ${randomUUID().slice(0, 6)}`)
  })

  test('creates with defaults and canonical values, then filters by the new types', async ({
    client: http,
    assert,
  }) => {
    const created = await asJson(http.post('/resources/suppliers').loginAs(admin.user)).json({
      code: code(),
      name: 'شركة التوريد المتحدة',
      commercialRegister: '1010123456',
      email: ' Sales@United.Example ',
      phone: '٠٥٠ ١٢٣ ٤٥٦٧',
      website: 'https://united.example',
      creditLimit: '500000',
      rating: '4.5',
      paymentMethods: ['cash', 'bank'],
      categories: [String(local.id)],
      orgUnitId: admin.orgUnitId,
    })
    assert.equal(created.status(), 201, JSON.stringify(created.body()))
    const data = created.body().data
    assert.include(data, {
      email: 'sales@united.example',
      phone: '0501234567',
      kind: 'local',
      paymentTermsDays: 30,
      discountRate: '0.00',
      rating: '4.5',
      creditLimit: '500000',
      country: null,
    })
    assert.deepEqual(data.paymentMethods, ['bank', 'cash'])
    assert.deepEqual(data.categories, [local.id])
    const listed = await asJson(
      http
        .get('/resources/suppliers')
        .qs({ 'filters[categories]': local.id, 'filters[paymentMethods]': 'cash' })
        .loginAs(admin.user)
    )
    listed.assertStatus(200)
    assert.deepEqual(
      listed.body().data.map((row: { id: number }) => row.id),
      [data.id]
    )
    assert.equal(listed.body().related.categories[0]._title, local.name)
  })

  test('the derived validator answers in Arabic and visibleWhen decides required', async ({
    client: http,
    assert,
  }) => {
    const invalid = await asJson(http.post('/resources/suppliers').loginAs(admin.user)).json({
      code: 'X-1',
      name: 'م',
      kind: 'local',
      commercialRegister: '1010123456',
      orgUnitId: admin.orgUnitId,
    })
    invalid.assertStatus(422)
    const body = JSON.stringify(invalid.body())
    assert.include(body, 'صيغة القيمة غير صحيحة')
    assert.include(body, 'عدد الأحرف أقل من الحد المطلوب (2)')
    const international = await asJson(http.post('/resources/suppliers').loginAs(admin.user)).json({
      code: code(),
      name: 'Global Parts',
      kind: 'international',
      orgUnitId: admin.orgUnitId,
    })
    international.assertStatus(422)
    assert.equal(international.body().error.code, 'E_REQUIRED')
    const saved = await asJson(http.post('/resources/suppliers').loginAs(admin.user)).json({
      code: code(),
      name: 'Global Parts',
      kind: 'international',
      country: 'ألمانيا',
      commercialRegister: '9999999999',
      orgUnitId: admin.orgUnitId,
    })
    saved.assertStatus(201)
    // The hidden local register was ignored.
    assert.isNull(saved.body().data.commercialRegister)
  })

  test('the editor carries options, constraints, defaults and visibility', async ({
    client: http,
    assert,
  }) => {
    const editor = await asJson(http.get('/resources/suppliers/create').loginAs(admin.user))
    editor.assertStatus(200)
    const form = editor.body()
    assert.deepInclude(form.defaults, {
      kind: 'local',
      paymentTermsDays: 30,
      discountRate: '0.00',
      paymentMethods: ['bank'],
    })
    assert.deepEqual(form.options.kind, [
      { value: 'local', label: 'محلي' },
      { value: 'international', label: 'دولي' },
    ])
    const field = (key: string) => form.fields.find((entry: { key: string }) => entry.key === key)
    assert.deepEqual(field('country').visibleWhen, { kind: 'international' })
    assert.include(field('rating'), { type: 'decimal', precision: 3, scale: 1, min: 0, max: 5 })
    assert.isTrue(
      form.options.categories.some((option: { value: string }) => option.value === String(local.id))
    )
  })

  test('a duplicate code per unit is 409 naming the fields', async ({ client: http, assert }) => {
    const value = code()
    const input = { code: value, name: 'مورد مكرر', commercialRegister: '1010123456' }
    const first = await asJson(http.post('/resources/suppliers').loginAs(admin.user)).json({
      ...input,
      orgUnitId: admin.orgUnitId,
    })
    first.assertStatus(201)
    const duplicate = await asJson(http.post('/resources/suppliers').loginAs(admin.user)).json({
      ...input,
      orgUnitId: admin.orgUnitId,
    })
    duplicate.assertStatus(409)
    assert.equal(duplicate.body().error.code, 'E_DUPLICATE')
    assert.include(duplicate.body().error.message, 'رمز المورد')
    // Another unit may reuse the code.
    const elsewhere = await asJson(http.post('/resources/suppliers').loginAs(outsider.user)).json({
      ...input,
      orgUnitId: outsider.orgUnitId,
    })
    elsewhere.assertStatus(201)
  })

  test('a create without a unit, or with a missing category, names the field (#130)', async ({
    client: http,
    assert,
  }) => {
    const fields = (response: { body: () => { errors: { field: string }[] } }) =>
      response.body().errors.map((entry) => entry.field)
    const unitless = await asJson(http.post('/resources/suppliers').loginAs(outsider.user)).json({
      code: code(),
      name: 'مورد بلا وحدة',
      commercialRegister: '1010123456',
    })
    unitless.assertStatus(422)
    assert.deepEqual(fields(unitless), ['orgUnitId'])
    assert.equal(unitless.body().errors[0].message, 'الوحدة التنظيمية مطلوبة')
    const missing = await asJson(http.post('/resources/suppliers').loginAs(outsider.user)).json({
      code: code(),
      name: 'مورد بتصنيف مفقود',
      commercialRegister: '1010123456',
      categories: [999999999],
      orgUnitId: outsider.orgUnitId,
    })
    missing.assertStatus(422)
    assert.deepEqual(fields(missing), ['categories'])
  })

  test('an outsider cannot link a category they cannot view', async ({ client: http, assert }) => {
    const denied = await asJson(http.post('/resources/suppliers').loginAs(outsider.user)).json({
      code: code(),
      name: 'مورد الوحدة',
      commercialRegister: '1010123456',
      categories: [local.id],
      orgUnitId: outsider.orgUnitId,
    })
    // A 422 naming the field, not a bare 404 (#130).
    denied.assertStatus(422)
    assert.deepEqual(
      denied.body().errors.map((entry: { field: string }) => entry.field),
      ['categories']
    )
    const allowed = await asJson(http.post('/resources/suppliers').loginAs(outsider.user)).json({
      code: code(),
      name: 'مورد الوحدة',
      commercialRegister: '1010123456',
      categories: [foreign.id],
      orgUnitId: outsider.orgUnitId,
    })
    allowed.assertStatus(201)
    const links = await knex()('suppliers_categories')
      .where('suppliers_id', allowed.body().data.id)
      .pluck('supply_categories_id')
    assert.deepEqual(links, [foreign.id])
  })

  test('a retired category is no longer offered or newly chosen, but stays linked (#116)', async ({
    client: http,
    assert,
  }) => {
    const [row] = await knex()('supply_categories')
      .insert({
        name: `فئة متقاعدة ${randomUUID().slice(0, 6)}`,
        org_unit_id: admin.orgUnitId,
        created_by: admin.user.id,
        updated_by: admin.user.id,
      })
      .returning('id')
    const retired = Number(row.id)
    const supplier = {
      code: code(),
      name: 'مورد الفئة الرئيسية',
      commercialRegister: '1010123456',
      orgUnitId: admin.orgUnitId,
    }
    const linked = await asJson(http.post('/resources/suppliers').loginAs(admin.user)).json({
      ...supplier,
      primaryCategory: retired,
    })
    linked.assertStatus(201)
    await knex()('supply_categories').where('id', retired).update({ active: false })
    const options = await asJson(
      http.get('/resources/suppliers/options/primaryCategory').loginAs(admin.user)
    )
    options.assertStatus(200)
    const offered = options.body().data.map((option: { value: string }) => option.value)
    assert.include(offered, String(local.id))
    assert.notInclude(offered, String(retired))
    // Choosing it is a 422 on the field, shaped like the validator's errors.
    const refused = await asJson(http.post('/resources/suppliers').loginAs(admin.user)).json({
      ...supplier,
      code: code(),
      primaryCategory: retired,
    })
    refused.assertStatus(422)
    assert.deepEqual(
      refused.body().errors.map((error: { field: string }) => error.field),
      ['primaryCategory']
    )
    assert.include(refused.body().errors[0].message, 'اختر قيمة من الخيارات المتاحة')
    // The supplier already linked to it still saves unchanged.
    const id = linked.body().data.id
    const saved = await asJson(http.patch(`/resources/suppliers/${id}`).loginAs(admin.user)).json({
      ...supplier,
      name: 'مورد الفئة الرئيسية المحدث',
      primaryCategory: retired,
    })
    saved.assertStatus(200)
    assert.equal(saved.body().data.primaryCategory, retired)
    // Its edit form still shows the retired category as its value.
    const editor = await asJson(http.get(`/resources/suppliers/${id}/edit`).loginAs(admin.user))
    editor.assertStatus(200)
    assert.include(
      editor.body().options.primaryCategory.map((option: { value: string }) => option.value),
      String(retired)
    )
  })
})
