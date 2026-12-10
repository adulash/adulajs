import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { fileURLToPath } from 'node:url'
import { diagnoseDomainModel } from 'adula'
import { registry } from '#start/modules'

test.group('Reference domain model', () => {
  // The consumer of the domain.model doctor check (#215): every acceptance resource has passed
  // the domain architect, and docs/domain-model.md names one owner resource per concept.
  test('docs/domain-model.md lists every registered resource with one owner per concept', async ({
    assert,
  }) => {
    assert.isAbove(registry.all().length, 10)
    const finding = await diagnoseDomainModel(fileURLToPath(app.appRoot), registry.all())
    assert.equal(finding.status, 'pass', finding.message)
  })
})
