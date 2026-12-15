import { test } from '@japa/runner'
import type { ApiClient, ApiRequest } from '@japa/api-client'
import type { UiActor } from '#tests/helpers/ui_fixtures'
import { removeStaffUnits, seedStaffUnits } from '#tests/helpers/staff_units'

type Row = { id: number; employee: number; [key: string]: unknown }

/**
 * Related columns over HTTP (ADR 062), the owner's case: the leave list is seen across units,
 * and `employee.jobTitle` shows only for the employees a manager may view through the unit
 * hierarchy. A hidden employee and a deleted one answer alike.
 */
test.group('Related columns over HTTP (ADR 062)', (group) => {
  const asJson = (request: ApiRequest) => request.header('Accept', 'application/json')
  let seeded: Awaited<ReturnType<typeof seedStaffUnits>>
  group.setup(async () => {
    seeded = await seedStaffUnits()
  })
  group.teardown(async () => {
    await removeStaffUnits(seeded.employees)
  })

  const titles = async (client: ApiClient, who: UiActor) => {
    const response = await asJson(
      client.get('/resources/staff_leaves').qs({ limit: 100 }).loginAs(who.user)
    )
    response.assertStatus(200)
    const byEmployee = new Map<number, Row>(
      (response.body().data as Row[]).map((row) => [row.employee, row])
    )
    return Object.fromEntries(
      Object.entries(seeded.employees).map(([key, id]) => {
        const row = byEmployee.get(id)!
        return [key, 'employee.jobTitle' in row ? row['employee.jobTitle'] : 'غير متاح']
      })
    )
  }

  test('a facility manager sees the job titles of the facility only', async ({
    client,
    assert,
  }) => {
    assert.deepEqual(await titles(client, seeded.facilityManager), {
      atFacility: 'مسمى atFacility',
      atRegion: 'غير متاح',
      elsewhere: 'غير متاح',
      gone: 'غير متاح',
    })
  })

  test('a region manager sees the facilities of the region and its own files', async ({
    client,
    assert,
  }) => {
    assert.deepEqual(await titles(client, seeded.regionManager), {
      atFacility: 'مسمى atFacility',
      atRegion: 'مسمى atRegion',
      elsewhere: 'غير متاح',
      gone: 'غير متاح',
    })
  })

  test('a hidden employee and a deleted one give the same row', async ({ client, assert }) => {
    const response = await asJson(
      client.get('/resources/staff_leaves').qs({ limit: 100 }).loginAs(seeded.facilityManager.user)
    )
    const rows = response.body().data as Row[]
    const row = (key: string) => rows.find((entry) => entry.employee === seeded.employees[key])!
    const shape = (entry: Row) =>
      Object.keys(entry)
        .filter((key) => !['id', 'employee', '_title'].includes(key))
        .sort()
    assert.deepEqual(shape(row('elsewhere')), shape(row('gone')))
    // Only the viewable employee's row reaches the related rows.
    assert.deepEqual(
      (response.body().related.employee as Row[]).map((entry) => entry.id),
      [seeded.employees.atFacility]
    )
    // The description offers the column, display only.
    const page = await client
      .get('/resources/staff_leaves')
      .loginAs(seeded.facilityManager.user)
      .withInertia()
    const field = page
      .body()
      .props.view.resource.fields.find(
        (entry: { key: string }) => entry.key === 'employee.jobTitle'
      )
    assert.include(field, { sortable: false, filterable: false })
    assert.deepEqual(field.relatedColumn, {
      link: 'employee',
      field: 'jobTitle',
      resource: 'staff_files',
    })
    // Not a sort key in this release.
    const sorted = await asJson(
      client
        .get('/resources/staff_leaves')
        .qs({ sort: 'employee.jobTitle' })
        .loginAs(seeded.facilityManager.user)
    )
    sorted.assertStatus(422)
  })
})
