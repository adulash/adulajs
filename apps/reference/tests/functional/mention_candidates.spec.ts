import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import {
  installSampleResources,
  removeSampleResources,
  seedActor,
  type UiActor,
} from '#tests/helpers/ui_fixtures'

const json = { Accept: 'application/json' }
const knex = () => db.connection().getWriteClient()

// #124: colleagues with the same name are told apart, and the pickers may ask for 25.
test.group('Mention candidates over HTTP (#124)', (group) => {
  let owner: UiActor
  let outsider: UiActor
  let base: string
  const tag = randomUUID().slice(0, 8)
  const twinName = `سامي الحربي ${tag}`
  const peerName = `قارئ العينة ${tag}`
  const names = { finance: `المالية ${tag}`, payroll: `الرواتب ${tag}` }
  const roles = { manager: `مدير ${tag}`, auditor: `مراجع ${tag}` }
  group.setup(async () => {
    owner = await seedActor([{ subject: 'all', action: 'manage' }], { fullName: 'هند المالكة' })
    const root = await knex()('org_units').where('id', owner.orgUnitId).first('path')
    // Both twins must read the record, whose unit is Finance: Payroll sits above it, so its
    // members' scope covers it too.
    const unit = async (name: string, parentId: number, path: string) => {
      const [row] = await knex()('org_units')
        .insert({ parent_id: parentId, name, type: 'unit', path })
        .returning('id')
      return Number(row.id)
    }
    const payrollPath = `${root.path}.payroll_${tag}`
    const payroll = await unit(names.payroll, owner.orgUnitId, payrollPath)
    const finance = await unit(names.finance, payroll, `${payrollPath}.finance_${tag}`)
    // Each fixture user holds one generated role; the twins' roles get readable names.
    const twin = async (unitId: number, role: string) => {
      const actor = await seedActor([{ subject: 'ui_samples', action: 'view' }], {
        orgUnitId: unitId,
        fullName: twinName,
        level: 0,
      })
      await knex()('roles').where('id', actor.roleId).update({ name: role })
      return actor
    }
    await twin(finance, roles.manager)
    await twin(payroll, roles.auditor)
    for (let index = 0; index < 12; index++)
      await seedActor([{ subject: 'ui_samples', action: 'view' }], {
        orgUnitId: finance,
        fullName: `${peerName} ${String(index).padStart(2, '0')}`,
        level: 0,
      })
    // Same name and permission, another organization: never offered.
    outsider = await seedActor([{ subject: 'ui_samples', action: 'manage' }], {
      fullName: `${peerName} خارجي`,
    })
    await installSampleResources()
    const actor = await adula().actors.load(owner.user.id)
    const saved = await adula().resources.save('ui_samples', actor, {
      title: 'عينة للإشارات',
      amount: 300,
      orgUnitId: finance,
    })
    base = `/resources/ui_samples/${Number(saved.id)}`
    return () => removeSampleResources()
  })

  test('two colleagues with the same name carry different details', async ({ client, assert }) => {
    const response = await client
      .get(`${base}/mentions`)
      .qs({ search: twinName })
      .loginAs(owner.user)
      .headers(json)
    response.assertStatus(200)
    const twins = response.body().data as { name: string; detail: string | null }[]
    assert.deepEqual(
      twins.map((user) => user.name),
      [twinName, twinName]
    )
    assert.sameMembers(
      twins.map((user) => user.detail),
      [`${roles.manager} · ${names.finance}`, `${roles.auditor} · ${names.payroll}`]
    )
  })

  test('ten by default; limit returns up to 25 readers', async ({ client, assert }) => {
    const ask = async (query: Record<string, string>) => {
      const response = await client
        .get(`${base}/mentions`)
        .qs({ search: peerName, ...query })
        .loginAs(owner.user)
        .headers(json)
      response.assertStatus(200)
      return (response.body().data as { id: number; name: string }[]).map((user) => user.name)
    }
    assert.lengthOf(await ask({}), 10)
    const asked = await ask({ limit: '25' })
    // Twelve readers match; the outsider shares the name but cannot read the record.
    assert.lengthOf(asked, 12)
    assert.notInclude(asked, `${peerName} خارجي`)
    assert.lengthOf(await ask({ limit: '1000' }), 12)
    assert.lengthOf(await ask({ limit: '3' }), 3)
  })

  test('the outsider still gets 404 with a limit', async ({ client }) => {
    const response = await client
      .get(`${base}/mentions`)
      .qs({ limit: 25 })
      .loginAs(outsider.user)
      .headers(json)
    response.assertStatus(404)
  })
})
