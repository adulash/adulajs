import { test } from '@japa/runner'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { diagnoseModuleBoundaries } from '../index.js'
import {
  moduleTables,
  publicSurfaces,
  rawTableAccesses,
} from '../src/commands/module_boundaries.js'
import { capabilityCatalog } from '../src/commands/capabilities.js'
import { registry } from './helpers.js'

const label = { ar: 'س' }
const resource = (name: string, fields = {}) => ({ name, label, scoped: true, fields })
const modules = [
  { name: 'orders', dependsOn: [], resources: [resource('orders'), resource('order_lines')] },
  {
    name: 'tasks',
    dependsOn: ['orders'],
    resources: [resource('tasks', { tags: { type: 'manyToMany', resource: 'orders', label } })],
  },
  { name: 'reports', dependsOn: [], resources: [resource('reports')] },
] as never

async function system(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'adula-boundaries-'))
  for (const [path, source] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), source)
  }
  return root
}

test.group('Application boundaries (#236)', () => {
  test('maps every table, join tables included, to its owner module', ({ assert }) => {
    const owners = moduleTables(modules)
    assert.equal(owners.get('orders'), 'orders')
    assert.equal(owners.get('order_lines'), 'orders')
    assert.equal(owners.get('tasks_tags'), 'tasks')
  })

  test('finds query builder calls and SQL on the given tables, not resource names', ({
    assert,
  }) => {
    const found = (source: string) =>
      rawTableAccesses(source, ['orders', 'order_lines']).map((hit) => `${hit.line}:${hit.table}`)
    assert.deepEqual(found("const order = await trx('orders').where('id', id).first()"), [
      '1:orders',
    ])
    assert.deepEqual(
      found("db.from('order_lines as l').join('orders as o', 'o.id', 'l.order_id')"),
      ['1:order_lines', '1:orders']
    )
    assert.deepEqual(
      found('await db.rawQuery(\n  `SELECT count(*) FROM "orders" WHERE id = ?`\n)'),
      ['2:orders']
    )
    assert.deepEqual(found("await trx.raw('update orders set total = 0')"), ['1:orders'])
    // The authorized service names resources, not tables; comments and other names are not hits.
    assert.deepEqual(found("await resources.save('orders', actor, values)"), [])
    assert.deepEqual(found("// trx('orders') would read another application"), [])
    assert.deepEqual(found("trx('orders_archive'); trx('my_orders')"), [])
    // Prose is not SQL; from/join/into count only beside a raw call or an SQL verb.
    assert.deepEqual(found("const hint = 'Read the total from orders and update it'"), [])
    assert.deepEqual(found("throw new Error('cannot join orders here')"), [])
  })

  test('warns on raw reads of another application and on undeclared imports', async ({
    assert,
  }) => {
    const root = await system({
      'app/modules/tasks/listeners/submitted.ts':
        "import { submittedOrder } from '#modules/orders/public'\nexport const x = (trx) => trx('orders').first()\n",
      'app/modules/tasks/services/own.ts': "export const own = (trx) => trx('tasks').first()\n",
      // Migrations reference other tables through foreign keys.
      'app/modules/tasks/migrations/1_create.ts':
        "table.integer('order_id').references('orders.id')\nawait db.from('orders')\n",
      'app/modules/reports/services/summary.ts':
        "import { submittedOrder } from '../../orders/public.js'\nexport const n = (db) => db.from('tasks_tags')\n",
      'app/modules/orders/public.ts':
        "export const submittedOrder = (trx, id) => trx('orders').where('id', id).first()\n",
      // Only a module's own migrations folder is skipped, not a nested one.
      'app/modules/reports/services/migrations/copy.ts': "await db.from('orders')\n",
    })
    try {
      const finding = await diagnoseModuleBoundaries(root, modules)
      assert.include(
        finding.message,
        'app/modules/reports/services/migrations/copy.ts:1 queries orders of orders'
      )
      assert.equal(finding.check, 'modules.boundaries')
      assert.equal(finding.status, 'warn')
      assert.include(
        finding.message,
        'app/modules/tasks/listeners/submitted.ts:2 queries orders of orders'
      )
      assert.include(
        finding.message,
        'app/modules/reports/services/summary.ts:2 queries tasks_tags of tasks'
      )
      assert.include(
        finding.message,
        "app/modules/reports/services/summary.ts imports orders/public.ts without dependsOn: ['orders']"
      )
      // Own tables, the owner's public.ts and migrations are not reported.
      assert.notInclude(finding.message, 'own.ts')
      assert.notInclude(finding.message, 'tasks/migrations')
      assert.notInclude(finding.message, 'orders/public.ts:')
      assert.notInclude(finding.message, 'submitted.ts imports')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('passes when applications read each other through public.ts', async ({ assert }) => {
    const root = await system({
      'app/modules/tasks/listeners/submitted.ts':
        "import { submittedOrder } from '#modules/orders/public'\nexport const x = (trx, id) => submittedOrder(trx, id)\n",
      'app/modules/orders/public.ts':
        "export const submittedOrder = (trx, id) => trx('orders').where('id', id).first()\nexport async function openOrders() {}\nconst hidden = 1\nexport { hidden as visible, type Shape }\nexport type { Other }\nexport enum Status { Open }\nexport abstract class Base {}\nexport declare const version: string\nexport default openOrders\n",
    })
    try {
      const finding = await diagnoseModuleBoundaries(root, modules)
      assert.equal(finding.status, 'pass', finding.message)
      // A system without app/modules folders passes too.
      const empty = await diagnoseModuleBoundaries(join(root, 'none'), modules)
      assert.equal(empty.status, 'pass')
      const surfaces = await publicSurfaces(root, modules)
      assert.deepEqual(surfaces, {
        orders: ['submittedOrder', 'openOrders', 'Status', 'Base', 'version', 'default', 'visible'],
      })
      const catalog = capabilityCatalog({ registry, surfaces: { orders: ['submittedOrder'] } })
      assert.include(catalog, 'Public surface (app/modules/orders/public.ts): `submittedOrder`')
      assert.include(capabilityCatalog(), 'app/modules/<app>/public.ts')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
