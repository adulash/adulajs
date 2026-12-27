import { test } from '@japa/runner'
import { ResourceRegistry, RolesAdmin, defineResource, type Resource } from '../index.js'
import { diagnoseScopeParentRoles } from '../src/commands/doctor.js'
import { customer, db, grantAdministrator, setup } from './helpers.js'
import { addUserProfileColumns } from './helpers/actors.js'

// The reproduction of #149: shops take their unit from a region; branch visits from a shop,
// else a region.
const label = (ar: string) => ({ ar, en: ar })
const crud = ['view', 'create', 'update', 'delete'] as const
const regions = defineResource({
  name: 'regions',
  label: label('المناطق'),
  scoped: true,
  fields: { name: { type: 'string', required: true, label: label('الاسم') } },
  list: ['name'],
  form: ['name'],
  show: ['name'],
  actions: [...crud],
})
const shops = defineResource({
  name: 'shops',
  label: label('المتاجر'),
  scoped: true,
  scope: { from: 'region' },
  fields: {
    region: { type: 'belongsTo', resource: 'regions', required: true, label: label('المنطقة') },
    name: { type: 'string', label: label('الاسم') },
  },
  list: ['region', 'name'],
  form: ['region', 'name'],
  show: ['region', 'name'],
  actions: [...crud],
})
const visits = defineResource({
  name: 'shop_visits',
  label: label('الزيارات'),
  scoped: true,
  scope: { from: 'shop', or: ['region'] },
  fields: {
    shop: { type: 'belongsTo', resource: 'shops', label: label('المتجر') },
    region: { type: 'belongsTo', resource: 'regions', label: label('المنطقة') },
  },
  list: ['shop', 'region'],
  form: ['shop', 'region'],
  show: ['shop', 'region'],
  actions: [...crud],
})
const registry = new ResourceRegistry().register([
  { name: 'customers', label: customer.label, dependsOn: [], resources: [customer] },
  {
    name: 'retail',
    label: label('التجزئة'),
    dependsOn: ['customers'],
    resources: [regions, shops, visits] as Resource[],
  },
])

test.group('Role scope-parent warnings (#149)', (group) => {
  const roles = new RolesAdmin(db, registry)
  group.setup(async () => {
    await setup()
    // Host applications own users; the administration guard reads these columns.
    await addUserProfileColumns()
    await grantAdministrator(1)
  })

  const fresh = async (name: string) => {
    const role = await roles.create(1, { name })
    return role.id
  }
  const warningsOf = async (roleId: number) => {
    const detail = await roles.get(roleId)
    return detail.warnings
  }
  // Each warning as [child, parent field, parent label].
  const gapsOf = async (roleId: number) => {
    const warnings = await warningsOf(roleId)
    return warnings.map((warning) => [warning.resource, warning.field, warning.parentLabel])
  }
  const grant = (roleId: number, subject: string, action: string, inverted = false) =>
    roles.setRule(1, roleId, { subject, action, inverted })

  test('crud on the child only names the parent, and view on it clears the warning', async ({
    assert,
  }) => {
    const roleId = await fresh('shop keepers')
    for (const action of crud) await grant(roleId, 'shops', action)
    assert.deepEqual(await warningsOf(roleId), [
      {
        resource: 'shops',
        resourceLabel: 'المتاجر',
        field: 'region',
        parent: 'regions',
        parentLabel: 'المناطق',
      },
    ])
    const view = await grant(roleId, 'regions', 'view')
    assert.deepEqual(await warningsOf(roleId), [])
    // Removing the parent rule brings the warning back.
    await roles.removeRule(1, roleId, view.id)
    assert.deepEqual(await gapsOf(roleId), [['shops', 'region', 'المناطق']])
  })

  test('every listed parent is named, the or parent too', async ({ assert }) => {
    const roleId = await fresh('visitors')
    await grant(roleId, 'shop_visits', 'create')
    assert.deepEqual(await gapsOf(roleId), [
      ['shop_visits', 'shop', 'المتاجر'],
      ['shop_visits', 'region', 'المناطق'],
    ])
    await grant(roleId, 'shops', 'view')
    assert.deepEqual(await gapsOf(roleId), [['shop_visits', 'region', 'المناطق']])
  })

  test('all, manage, deny and conditions behave as in the doctor', async ({ assert }) => {
    // manage on the child writes it; a deny on the parent grants nothing.
    const managers = await fresh('shop managers')
    await grant(managers, 'shops', 'manage')
    await grant(managers, 'regions', 'view', true)
    assert.deepEqual(await gapsOf(managers), [['shops', 'region', 'المناطق']])
    // manage on the parent grants view.
    await grant(managers, 'regions', 'manage')
    assert.deepEqual(await warningsOf(managers), [])
    // all/manage covers every parent.
    const everything = await fresh('everything')
    await grant(everything, 'all', 'manage')
    assert.deepEqual(await warningsOf(everything), [])
    // A denied write is not a write.
    const denied = await fresh('denied writers')
    await grant(denied, 'shops', 'create', true)
    assert.deepEqual(await warningsOf(denied), [])
    // A conditional view rule still counts, as in the doctor.
    const conditional = await fresh('conditional')
    await grant(conditional, 'shops', 'update')
    await roles.setRule(1, conditional, {
      subject: 'regions',
      action: 'view',
      conditions: { name: 'north' },
    })
    assert.deepEqual(await warningsOf(conditional), [])
    // The doctor reaches the same verdicts from the same rules.
    const doctor = diagnoseScopeParentRoles(
      registry.all(),
      await Promise.all(
        [managers, everything, denied, conditional].map(async (id) => {
          const detail = await roles.get(id)
          return { name: detail.name, rules: detail.rules }
        })
      )
    )
    assert.equal(doctor.status, 'pass')
  })

  test('the doctor output is unchanged', ({ assert }) => {
    const finding = diagnoseScopeParentRoles(registry.all(), [
      { name: 'keeper', rules: [{ subject: 'shops', action: ['create', 'update'] }] },
      { name: 'visitor', rules: [{ subject: 'shop_visits', action: 'update' }] },
      {
        name: 'complete',
        rules: [
          { subject: 'all', action: 'manage' },
          { subject: 'regions', action: 'view' },
        ],
      },
    ])
    assert.deepEqual(finding, {
      check: 'roles.scope_parents',
      status: 'warn',
      message:
        'Roles may write scope-inheriting records without viewing their parent; those creates and updates are refused: ' +
        'role "keeper": create/update on shops needs view on regions (scope.from region), ' +
        'role "visitor": create/update on shop_visits needs view on shops (scope.from shop), ' +
        'role "visitor": create/update on shop_visits needs view on regions (scope.or region)',
    })
    assert.deepEqual(diagnoseScopeParentRoles(registry.all(), []), {
      check: 'roles.scope_parents',
      status: 'pass',
      message: 'Every role that writes a scope-inheriting record may view its parent',
    })
  })
})
