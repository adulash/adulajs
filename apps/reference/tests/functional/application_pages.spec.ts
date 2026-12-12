import { test } from '@japa/runner'
import router from '@adonisjs/core/services/router'
import { diagnoseModulePages } from 'adula'
import { registry } from '#start/modules'

test.group('Reference application pages', () => {
  // The consumer of the navigation.pages doctor check (#235): the suppliers example declares
  // «مواعيد المراجعة» at /suppliers/reviews, the route serves it, and its nav: false list is
  // the page's resource.
  test('every declared page has its route and no application route is undeclared', ({ assert }) => {
    router.commit()
    const routes = Object.values(router.toJSON()).flatMap((list) =>
      list.map((route) => ({ pattern: route.pattern, methods: route.methods }))
    )
    const findings = diagnoseModulePages(registry.modules(), routes)
    assert.deepEqual(
      findings.map((finding) => [finding.check, finding.status, finding.message]),
      [
        [
          'navigation.pages',
          'pass',
          'Every declared page has a route and every application route is a declared page',
        ],
        ['navigation.hidden', 'pass', 'Every resource left out of the menu is shown by a page'],
      ]
    )
    assert.isTrue(registry.modules().some((module) => module.pages?.length))
  })
})
