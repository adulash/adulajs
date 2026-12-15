import { test } from '@japa/runner'
import type { ApiClient, ApiRequest, ApiResponse } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import { seedModules } from 'adula'
import { registry } from '#start/modules'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/**
 * The consumer of ADR 063: leave_requests declares comments, history, activity, saved views
 * and export (docs/domain-model.md gives the reasons). Its routes refuse the other record
 * features, and a resource without `features` (suppliers) keeps every one.
 */
test.group('Record features over HTTP (ADR 063)', (group) => {
  const knex = () => db.connection().getWriteClient()
  const asJson = (request: ApiRequest) =>
    request.withCsrfToken().header('Accept', 'application/json')
  let admin: UiActor

  group.setup(async () => {
    admin = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'مدير الإجازات' })
    await seedModules(knex(), registry, admin.user.id)
  })

  /** A pending leave request of the administrator; returns its record path. */
  async function leave(client: ApiClient) {
    const created = await asJson(client.post('/resources/leave_requests').loginAs(admin.user)).json(
      {
        employee: admin.user.id,
        startDate: '2026-12-20',
        endDate: '2026-12-22',
        reason: 'إجازة سنوية',
        status: 'pending',
        orgUnitId: admin.orgUnitId,
      }
    )
    created.assertStatus(201)
    return `/resources/leave_requests/${created.body().data.id}`
  }

  test('the list and the record describe only the enabled features', async ({ client, assert }) => {
    const base = await leave(client)
    const page = await client
      .get('/resources/leave_requests')
      .loginAs(admin.user)
      .header('Accept', 'text/html')
      .withInertia()
    page.assertStatus(200)
    const description = page.body().props.view.resource
    assert.deepEqual(description.features, [
      'comments',
      'history',
      'activity',
      'savedViews',
      'export',
    ])
    assert.isTrue(description.exportable)
    const state = await asJson(client.get(`${base}/collaboration`).loginAs(admin.user))
    state.assertStatus(200)
    assert.deepEqual(state.body().features, ['comments', 'history'])
    // A resource without `features` keeps every record feature.
    const suppliers = await client
      .get('/resources/suppliers')
      .loginAs(admin.user)
      .header('Accept', 'text/html')
      .withInertia()
    suppliers.assertStatus(200)
    assert.lengthOf(suppliers.body().props.view.resource.features, 10)
  })

  test('disabled features are refused and enabled ones still work', async ({ client, assert }) => {
    const base = await leave(client)
    const as = (request: ApiRequest) => asJson(request.loginAs(admin.user))
    const comment = await as(client.post(`${base}/comments`)).json({ body: 'موافق مبدئيًا' })
    assert.oneOf(comment.status(), [200, 201])
    const disabled: ApiResponse[] = [
      await as(client.put(`${base}/follow`)).json({ following: true }),
      await as(client.put(`${base}/tags`)).json({ tags: ['عاجل'] }),
      await as(client.get('/resources/leave_requests/tag-options')),
      await as(client.get('/resources/leave_requests/print-templates')),
      await as(client.get(`${base}/print`)),
      await as(client.get(`${base}/assignments`)),
      await as(client.post(`${base}/assignments`)).json({
        assigneeId: admin.user.id,
        title: 'راجع الطلب',
      }),
      await as(client.get('/resources/leave_requests/imports/template')),
      await as(client.get('/resources/leave_requests').qs({ tag: 'عاجل' })),
    ]
    assert.deepEqual(
      disabled.map((response) => [response.status(), response.body().error?.code]),
      disabled.map(() => [404, 'E_FEATURE_DISABLED'])
    )
    const exported = await client
      .get('/resources/leave_requests/export')
      .loginAs(admin.user)
      .header('Accept', 'text/csv')
    exported.assertStatus(200)
    const view = await as(client.get(`${base}/view`))
    view.assertStatus(200)
    assert.isAbove(view.body().activity.length, 0)
  })
})
