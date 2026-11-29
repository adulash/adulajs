import { test } from '@japa/runner'
import type { ApiRequest } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import adulaConfig from '#config/adula'
import { adula } from '#services/adula'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/** A calendar day in the system time zone, `days` after today. */
function systemDay(days = 0) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: adulaConfig.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
  return new Date(Date.parse(`${parts}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

/**
 * #115 through HTTP, on the supplier evaluations fixture: the create form shows today, the
 * only supplier the evaluator may choose is preselected, and a future date is 422 on the field.
 */
test.group('Per-request defaults and date limits over HTTP (#115)', (group) => {
  const asJson = (request: ApiRequest) =>
    request.withCsrfToken().header('Accept', 'application/json')
  let evaluator: UiActor
  let supplierId: number
  group.setup(async () => {
    evaluator = await seedActor([
      { subject: 'supplier_evaluations', action: 'manage' },
      { subject: 'suppliers', action: 'view' },
    ])
    const supplier = await adula().resources.systemSave(
      'suppliers',
      {
        code: 'SUP-0115',
        name: 'مورد التقييم',
        commercialRegister: '1010123456',
        orgUnitId: evaluator.orgUnitId,
      },
      undefined,
      { actorId: evaluator.user.id }
    )
    supplierId = Number(supplier.id)
  })

  test('the create form shows today and the only supplier', async ({ client, assert }) => {
    const response = await asJson(
      client.get('/resources/supplier_evaluations/create').loginAs(evaluator.user)
    )
    response.assertStatus(200)
    assert.deepEqual(response.body().defaults, {
      supplierId,
      evaluatedOn: systemDay(),
      nextReviewOn: systemDay(90),
    })
    const field = (key: string) =>
      response.body().fields.find((entry: { key: string }) => entry.key === key)
    // The limits reach the form resolved for today, so the date picker can disable the rest.
    assert.include(field('evaluatedOn'), { max: systemDay() })
    assert.include(field('nextReviewOn'), { min: systemDay() })
  })

  test('a future date is 422 on the field; today and the defaults save', async ({
    client,
    assert,
  }) => {
    const future = await asJson(
      client.post('/resources/supplier_evaluations').loginAs(evaluator.user)
    ).json({ supplierId, evaluatedOn: systemDay(1) })
    future.assertStatus(422)
    assert.deepEqual(
      future.body().errors.map((error: { field: string }) => error.field),
      ['evaluatedOn']
    )
    // The limit reads as a date in the configured calendar (Gregorian by default).
    const readable = new Intl.DateTimeFormat('ar-u-ca-gregory-nu-latn', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(`${systemDay()}T00:00:00Z`))
    assert.equal(future.body().errors[0].message, `يجب ألا يتجاوز التاريخ ${readable}`)
    const saved = await asJson(
      client.post('/resources/supplier_evaluations').loginAs(evaluator.user)
    ).json({ supplierId })
    saved.assertStatus(201)
    assert.include(saved.body().data, {
      supplierId,
      evaluatedOn: systemDay(),
      nextReviewOn: systemDay(90),
    })
    // A review day that has passed stays on the evaluation: an unchanged value is not
    // re-checked against `min: 'today'`, while moving it to another past day is refused.
    const id = saved.body().data.id
    await db
      .from('supplier_evaluations')
      .where('id', id)
      .update({ next_review_on: systemDay(-5) })
    const kept = await asJson(
      client.patch(`/resources/supplier_evaluations/${id}`).loginAs(evaluator.user)
    ).json({ supplierId, evaluatedOn: systemDay(), nextReviewOn: systemDay(-5), notes: 'تم' })
    kept.assertStatus(200)
    const moved = await asJson(
      client.patch(`/resources/supplier_evaluations/${id}`).loginAs(evaluator.user)
    ).json({ supplierId, evaluatedOn: systemDay(), nextReviewOn: systemDay(-4), notes: 'تم' })
    moved.assertStatus(422)
    assert.deepEqual(
      moved.body().errors.map((error: { field: string }) => error.field),
      ['nextReviewOn']
    )
  })
})
