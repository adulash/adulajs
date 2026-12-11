import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { fileURLToPath } from 'node:url'
import { diagnoseModuleBoundaries } from 'adula'
import { registry } from '#start/modules'

test.group('Reference application boundaries', () => {
  // The consumer of the public surface (#236): tasks reads submitted orders through
  // orders/public.ts, and no acceptance application queries another one's tables.
  test('no application queries another application or imports an undeclared one', async ({
    assert,
  }) => {
    assert.isAbove(registry.modules().length, 3)
    const finding = await diagnoseModuleBoundaries(
      fileURLToPath(app.appRoot),
      registry.modules(),
      (module) => `tests/fixtures/modules/${module}`
    )
    assert.equal(finding.status, 'pass', finding.message)
  })
})
