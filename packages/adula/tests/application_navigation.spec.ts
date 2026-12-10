import { test } from '@japa/runner'
import knex from 'knex'
import { defineResource, ResourceRegistry, ResourceService } from '../index.js'
import type { Actor, Module, ModulePage, Resource } from '../index.js'

// Navigation reads definitions and rules only; the client is never queried.
const db = knex({ client: 'pg' })

const resource = (name: string, extra: Pick<Resource, 'nav'> = {}) =>
  defineResource({
    name,
    label: { ar: `قائمة ${name}`, en: name },
    scoped: false,
    fields: { name: { type: 'string', label: { ar: 'الاسم' } } },
    list: ['name'],
    form: ['name'],
    show: ['name'],
    actions: ['view', 'create', 'update', 'delete'],
    ...extra,
  })

const reviews = { key: 'reviews', label: { ar: 'المراجعات' }, route: '/suppliers/reviews' }

function suppliersModule(pages: ModulePage[], extra: Partial<Module> = {}): Module {
  return {
    name: 'suppliers',
    label: { ar: 'الموردون' },
    dependsOn: [],
    resources: [
      resource('categories'),
      resource('suppliers'),
      resource('evaluations', { nav: false }),
    ],
    pages,
    ...extra,
  }
}

const actor = (rules: Actor['rules']): Actor => ({ id: 9, orgPaths: [], permissionLevel: 0, rules })

test.group('Application pages and navigation (#217)', () => {
  test('a module declares pages that the registry validates', ({ assert }) => {
    const register =
      (pages: unknown[], extra: Partial<Module> = {}) =>
      () =>
        new ResourceRegistry().register([suppliersModule(pages as ModulePage[], extra)])
    assert.doesNotThrow(register([{ ...reviews, resource: 'evaluations', icon: 'calendar-clock' }]))
    assert.doesNotThrow(register([{ ...reviews, route: '/suppliers', resource: 'suppliers' }]))
    assert.throws(register([{ ...reviews, key: 'Reviews', resource: 'suppliers' }]), /page key/)
    assert.throws(
      register([
        { ...reviews, resource: 'suppliers' },
        { ...reviews, route: '/suppliers/other', resource: 'suppliers' },
      ]),
      /duplicate page reviews/
    )
    assert.throws(
      register([
        { ...reviews, resource: 'suppliers' },
        { ...reviews, key: 'again', resource: 'suppliers' },
      ]),
      /duplicate page route/
    )
    assert.throws(register([{ ...reviews, label: { ar: ' ' }, resource: 'suppliers' }]), /Arabic/)
    // The route lies under the application's own address and carries no parameters.
    for (const route of [
      '/orders/reviews',
      '/suppliersx',
      '/suppliers/:id',
      '/suppliers/a?b=1',
      'suppliers/a',
      '/suppliers/',
    ])
      assert.throws(register([{ ...reviews, route, resource: 'suppliers' }]), /route must be/)
    assert.throws(register([{ ...reviews, resource: 'missing' }]), /unknown resource/)
    assert.throws(
      register([{ ...reviews, resource: 'suppliers', action: 'submit' }]),
      /does not offer submit/
    )
    assert.throws(register([{ ...reviews, resource: 'suppliers', icon: '' }]), /icon/)
    // A page may show a resource of a module it depends on, never of another one.
    const people: Module = {
      name: 'people',
      label: { ar: 'الأشخاص' },
      dependsOn: [],
      resources: [resource('employees')],
    }
    assert.throws(
      () =>
        new ResourceRegistry().register([
          people,
          suppliersModule([{ ...reviews, resource: 'employees' }]),
        ]),
      /Undeclared dependency: suppliers -> people/
    )
    assert.doesNotThrow(() =>
      new ResourceRegistry().register([
        people,
        suppliersModule([{ ...reviews, resource: 'employees' }], { dependsOn: ['people'] }),
      ])
    )
    // A module named like a framework address cannot have pages under it.
    assert.throws(
      () =>
        new ResourceRegistry().register([
          {
            name: 'resources',
            label: { ar: 'موارد' },
            dependsOn: [],
            resources: [resource('things')],
            pages: [{ ...reviews, route: '/resources/board', resource: 'things' }],
          },
        ]),
      /an address of the framework/
    )
    assert.throws(
      () => resource('broken', { nav: 'no' as unknown as boolean }),
      /nav must be true or false/
    )
  })

  test('applications list pages first, then resource lists, by permission', ({ assert }) => {
    const registry = new ResourceRegistry().register([
      suppliersModule([
        { ...reviews, resource: 'evaluations', icon: 'calendar-clock' },
        {
          key: 'intake',
          label: { ar: 'تسجيل مورد' },
          route: '/suppliers/intake',
          resource: 'suppliers',
          action: 'create',
        },
      ]),
      {
        name: 'empty',
        label: { ar: 'تطبيق بلا صفحات' },
        dependsOn: [],
        resources: [resource('hidden_only', { nav: false })],
      },
    ])
    const service = new ResourceService(db, registry)
    const manager = actor([{ subject: 'all', action: 'manage' }])
    assert.deepEqual(service.applications(manager), [
      {
        name: 'suppliers',
        label: 'الموردون',
        href: '/suppliers/reviews',
        tabs: [
          {
            key: 'reviews',
            kind: 'page',
            label: 'المراجعات',
            href: '/suppliers/reviews',
            icon: 'calendar-clock',
          },
          { key: 'intake', kind: 'page', label: 'تسجيل مورد', href: '/suppliers/intake' },
          {
            key: 'categories',
            kind: 'resource',
            label: 'قائمة categories',
            href: '/resources/categories',
          },
          {
            key: 'suppliers',
            kind: 'resource',
            label: 'قائمة suppliers',
            href: '/resources/suppliers',
          },
        ],
      },
    ])
    // `nav: false` leaves the list out of both shapes; the earlier shape is unchanged otherwise.
    assert.deepEqual(
      service.navigation(manager).map((entry) => entry.name),
      ['categories', 'suppliers']
    )
    // A reader of suppliers sees their list, not the pages of other resources or actions.
    const supplierReader = actor([{ subject: 'suppliers', action: 'view' }])
    const [app] = service.applications(supplierReader)
    assert.deepEqual(
      app.tabs.map((tab) => tab.key),
      ['suppliers']
    )
    assert.equal(app.href, '/resources/suppliers')
    // The evaluations page shows for its permission even though its list is hidden.
    const evaluator = actor([{ subject: 'evaluations', action: 'view' }])
    assert.deepEqual(
      service.applications(evaluator).flatMap((entry) => entry.tabs.map((tab) => tab.key)),
      ['reviews']
    )
    // An application with no tab for the actor is not presented at all.
    assert.deepEqual(service.applications(actor([])), [])
    // A role that reads a resource only for record titles gets no page on it (#141).
    const titleOnly = actor([{ subject: 'evaluations', action: 'view', fields: ['name'] }])
    assert.deepEqual(service.applications(titleOnly), [])
  })

  test('a module may interleave its pages and resource lists in `tabs`', ({ assert }) => {
    const pages = [
      { ...reviews, resource: 'evaluations' },
      {
        key: 'intake',
        label: { ar: 'تسجيل مورد' },
        route: '/suppliers/intake',
        resource: 'suppliers',
      },
    ]
    const keys = (tabs?: string[]) => {
      const registry = new ResourceRegistry().register([suppliersModule(pages, { tabs })])
      const [app] = new ResourceService(db, registry).applications(
        actor([{ subject: 'all', action: 'manage' }])
      )
      return { keys: app.tabs.map((tab) => tab.key), href: app.href }
    }
    // Without `tabs`, pages then lists, as declared.
    assert.deepEqual(keys().keys, ['reviews', 'intake', 'categories', 'suppliers'])
    // Named tabs first, in their order; the others follow in the default order.
    assert.deepEqual(keys(['suppliers', 'reviews']), {
      keys: ['suppliers', 'reviews', 'intake', 'categories'],
      href: '/resources/suppliers',
    })
    // A hidden list (`nav: false`) or a tab the actor cannot see is simply absent.
    assert.deepEqual(keys(['evaluations', 'intake']).keys, [
      'intake',
      'reviews',
      'categories',
      'suppliers',
    ])
    const register =
      (tabs: string[], extra: ModulePage[] = []) =>
      () =>
        new ResourceRegistry().register([suppliersModule([...pages, ...extra], { tabs })])
    assert.throws(register(['missing']), /tabs names no page or resource: missing/)
    assert.throws(register(['reviews', 'reviews']), /tabs repeats reviews/)
    // A page key may not also name a resource of the module: `tabs` could not tell them apart.
    assert.throws(
      register(
        [],
        [{ ...reviews, key: 'suppliers', route: '/suppliers/list', resource: 'suppliers' }]
      ),
      /the key names a resource of the module/
    )
  })
})
