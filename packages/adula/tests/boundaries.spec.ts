import { test } from '@japa/runner'
import { Linter } from 'eslint'
// The package ships this ESLint plugin as JavaScript for host compatibility.
import plugin from '../src/eslint/index.js'

test.group('Agent boundaries', () => {
  const linter = new Linter()
  const verify = (code: string, filename = 'app/modules/orders/example.js') =>
    linter.verify(
      code,
      [
        {
          files: ['**/*.js'],
          plugins: { adula: plugin },
          rules: {
            'adula/no-cross-module-controller': 'error',
            'adula/no-cross-module-import': 'error',
            'adula/no-direct-to-json': 'error',
            'adula/no-core-patching': 'error',
            'adula/no-system-save-in-controllers': 'error',
          },
        },
      ],
      { filename }
    )
  test('rejects controller imports across modules', ({ assert }) => {
    assert.equal(
      verify("import Tasks from '#modules/tasks/controllers/tasks'")[0].ruleId,
      'adula/no-cross-module-controller'
    )
    assert.lengthOf(verify("import Orders from '#modules/orders/controllers/orders'"), 0)
  })
  test('another application is imported only through its public.ts (#236)', ({ assert }) => {
    const rule = 'adula/no-cross-module-import'
    const from = 'app/modules/tasks/listeners/order_submitted.js'
    const refused = (code: string, filename = from) =>
      verify(code, filename).some((message) => message.ruleId === rule)
    // Internals of another application, in alias, relative and dynamic form, and re-exports.
    for (const code of [
      "import Order from '#modules/orders/models/orders'",
      "import { openOrders } from '#modules/orders/services/orders'",
      "import orders from '#modules/orders/module'",
      "import orders from '../../orders/resources/orders.js'",
      "export { openOrders } from '#modules/orders/services/orders'",
      "export * from '../../orders/models/orders.js'",
      "const load = () => import('#modules/orders/services/orders')",
      "import { order } from '#tests/fixtures/modules/orders/models/orders'",
    ])
      assert.isTrue(refused(code), code)
    // The public surface, and the application's own files.
    for (const code of [
      "import { submittedOrder } from '#modules/orders/public'",
      "import { submittedOrder } from '#modules/orders/public.js'",
      "import { submittedOrder } from '../../orders/public.js'",
      "import { submittedOrder } from '#tests/fixtures/modules/orders/public'",
      "import Task from '#modules/tasks/models/tasks'",
      "import Task from '../models/tasks.js'",
      "import { defineResource } from 'adula'",
      // A file beside the module directories and a package path are not applications.
      "import { registry } from '../../registry.js'",
      "import x from 'some-package/modules/orders/models/orders'",
    ])
      assert.isFalse(refused(code), code)
    // The rightmost modules/ segment names both sides.
    assert.isTrue(
      refused(
        "import Order from '../../orders/models/orders.js'",
        'packages/modules/app/modules/tasks/listeners/order_submitted.js'
      )
    )
    // Code outside an application (start/modules.ts, controllers) may import modules.
    assert.isFalse(refused("import orders from '#modules/orders/module'", 'start/modules.js'))
    assert.include(
      verify("import Order from '#modules/orders/models/orders'", from)[0].message,
      'orders/public.ts'
    )
  })
  test('rejects model toJSON and installed-package patching', ({ assert }) => {
    assert.equal(verify('record.toJSON()')[0].ruleId, 'adula/no-direct-to-json')
    assert.equal(verify("import patch from 'patch-package'")[0].ruleId, 'adula/no-core-patching')
    assert.lengthOf(verify('serialize(resource, record, ability, actor)'), 0)
  })
  test('system writes stay out of request handlers', ({ assert }) => {
    const call = "await adula().resources.systemSave('orders', values, id, { actorId })"
    for (const file of [
      'app/controllers/orders_controller.js',
      'app/modules/orders/controllers/decisions_controller.js',
      'start/routes.js',
    ])
      assert.equal(verify(call, file)[0]?.ruleId, 'adula/no-system-save-in-controllers', file)
    assert.equal(
      verify("await resources.rehome('orders', id, { actorId })", 'start/routes.js')[0]?.ruleId,
      'adula/no-system-save-in-controllers'
    )
    // Listeners and module services may write for the system after their own checks.
    for (const file of [
      'app/modules/orders/listeners/visit_completed.js',
      'app/modules/orders/services/visits.js',
    ])
      assert.lengthOf(verify(call, file), 0, file)
  })
})
