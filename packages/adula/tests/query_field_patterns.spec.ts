import { test } from '@japa/runner'
import { ResourceService } from '../index.js'
import type { Actor, Rule } from '../index.js'
import { db } from './helpers.js'
import { failure } from './helpers/failure.js'
import { clerk, listRegistry, setupListItems } from './helpers/list_items.js'

const service = () => new ResourceService(db, listRegistry)

/** The clerk, with `qty` hidden on closed items by a conditional field rule naming `fields`. */
const hiding = (fields: string[]): Actor =>
  clerk({
    rules: [
      ...clerk().rules,
      {
        subject: 'list_items',
        action: 'view',
        fields,
        conditions: { status: 'closed' },
        inverted: true,
      } satisfies Rule,
    ],
  })

/**
 * #244: a conditional field rule decides per record whether a field is readable, so sorting or
 * filtering every row by it would reveal the hidden values through order and membership. The
 * ability matches rule fields with CASL patterns (`qt*`, `*`), and so must the query check.
 */
test.group('Sort and filter respect field patterns in conditional rules (#244)', (group) => {
  group.setup(() => setupListItems())

  for (const fields of [['qty'], ['qt*'], ['*']])
    test(`a field covered by ${JSON.stringify(fields)} is refused for sort and filter`, async ({
      assert,
    }) => {
      const actor = hiding(fields)
      // The rule hides the value on closed rows, as the list shows it.
      const page = await service().list('list_items', actor, { sort: 'id' })
      const closed = page.data.filter((row) => !('qty' in row))
      assert.lengthOf(closed, 1)
      const sorted = await failure(() =>
        service().list('list_items', actor, { sort: 'qty', direction: 'desc' })
      )
      assert.equal(sorted.status, 403)
      assert.equal(sorted.code, 'E_FIELD_FORBIDDEN')
      const filtered = await failure(() =>
        service().list('list_items', actor, { filters: { qty: { gte: '10' } } })
      )
      // Filters refuse any field the actor may not query with one answer (422 E_FILTER).
      assert.equal(filtered.status, 422)
      assert.equal(filtered.code, 'E_FILTER')
      const equal = await failure(() =>
        service().list('list_items', actor, { filters: { qty: '10' } })
      )
      assert.equal(equal.code, 'E_FILTER')
      // Totals and groups by it are refused alike.
      const summed = await failure(() => service().aggregate('list_items', actor, { sum: ['qty'] }))
      assert.equal(summed.code, 'E_FIELD_FORBIDDEN')
      const grouped = await failure(() =>
        service().aggregate('list_items', actor, { groupBy: ['qty'] })
      )
      assert.equal(grouped.code, 'E_FIELD_FORBIDDEN')
      // The list description offers neither control for it.
      const qty = service()
        .describe('list_items', actor)
        .fields.find((field) => field.key === 'qty')!
      assert.isFalse(qty.sortable)
      assert.isFalse(qty.filterable)
    })

  test('a pattern that does not cover the field leaves it queryable', async ({ assert }) => {
    const actor = hiding(['ti*'])
    const sorted = await service().list('list_items', actor, { sort: 'qty', direction: 'desc' })
    assert.deepEqual(
      sorted.data.map((row) => row.qty),
      [15, 10, 5]
    )
    const filtered = await service().list('list_items', actor, {
      filters: { qty: { gte: '10' } },
      sort: 'qty',
    })
    assert.deepEqual(
      filtered.data.map((row) => row.qty),
      [10, 15]
    )
    const title = await failure(() => service().list('list_items', actor, { sort: 'title' }))
    assert.equal(title.code, 'E_FIELD_FORBIDDEN')
    // `title` is the searchable field: search over it is refused once a pattern covers it.
    const search = await failure(() => service().list('list_items', actor, { search: 'Beta' }))
    assert.equal(search.code, 'E_SEARCH')
  })
})
