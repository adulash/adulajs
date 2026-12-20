import { test } from '@japa/runner'
import { BaseModel } from '@adonisjs/lucid/orm'
import db from '@adonisjs/lucid/services/db'
import { createResourceTable, defineResource } from 'adula'
import type { Module, RecordData } from 'adula'
import { adula } from '#services/adula'
import { modules, registry } from '#start/modules'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

const json = { Accept: 'application/json' }
const knex = () => db.connection().getWriteClient()

/** The resource of the #120 reproduction: records are named by their `code`. */
const coded = defineResource({
  name: 'coded_contracts',
  label: { ar: 'العقود المرمّزة', en: 'Coded contracts' },
  model: BaseModel,
  scoped: true,
  fields: {
    code: { type: 'string', required: true, label: { ar: 'الرمز', en: 'Code' } },
    notes: { type: 'text', label: { ar: 'ملاحظات', en: 'Notes' } },
  },
  title: ['code'],
  list: ['code', 'notes'],
  form: ['code', 'notes'],
  show: ['code', 'notes'],
  actions: ['view', 'create', 'update', 'delete'],
  validator: { validate: async (data: unknown) => data as RecordData },
})
const codedModule: Module = {
  name: 'record_names_fixture',
  label: { ar: 'عقود مرمّزة', en: 'Coded contracts' },
  dependsOn: [],
  resources: [coded],
}

/** Rows keyed by (resource, record_id) that this suite writes. */
async function purge() {
  for (const table of ['comments', 'followers', 'activities', 'field_changes'])
    await knex()(table).where('resource', 'coded_contracts').del()
  await knex()('notifications').where('resource', 'coded_contracts').del()
}

// #120 reproduction: user A follows a record named by `title: ['code']`, user B comments on
// it, and A's /notifications reads «تعليق جديد على <الكيان> «<code>»».
test.group('Collaboration notifications name the record by its title (#120)', (group) => {
  let follower: UiActor
  let author: UiActor
  let id: number
  let base: string
  group.setup(async () => {
    follower = await seedActor([{ subject: 'coded_contracts', action: 'view' }], {
      fullName: 'أمل المتابِعة',
      level: 0,
    })
    author = await seedActor([{ subject: 'coded_contracts', action: 'manage' }], {
      orgUnitId: follower.orgUnitId,
      fullName: 'بدر المعلّق',
      level: 0,
    })
    await knex().raw('DROP TABLE IF EXISTS coded_contracts CASCADE')
    await purge()
    await createResourceTable(knex(), coded)
    registry.register([...modules, codedModule])
    const saved = await adula().resources.save(
      'coded_contracts',
      await adula().actors.load(author.user.id),
      { code: 'CT-120', notes: 'عقد التوريد السنوي', orgUnitId: follower.orgUnitId }
    )
    id = Number(saved.id)
    base = `/resources/coded_contracts/${id}`
    return async () => {
      registry.register(modules)
      await knex().raw('DROP TABLE IF EXISTS coded_contracts CASCADE')
      await purge()
    }
  })

  test("the follower's notification names the commented record by its code", async ({
    client,
    assert,
  }) => {
    const followed = await client
      .put(`${base}/follow`)
      .loginAs(follower.user)
      .withCsrfToken()
      .headers(json)
      .json({ following: true })
    followed.assertStatus(200)

    const created = await client
      .post(`${base}/comments`)
      .loginAs(author.user)
      .withCsrfToken()
      .headers(json)
      .json({ body: 'أرفقت نسخة الملحق' })
    created.assertStatus(201)

    const inbox = await client.get('/notifications').loginAs(follower.user).headers(json)
    inbox.assertStatus(200)
    const rows = (inbox.body().data as { title: string; body: string }[]).filter((row) =>
      row.title.startsWith('تعليق جديد')
    )
    assert.deepEqual(
      rows.map((row) => [row.title, row.body]),
      [['تعليق جديد على العقود المرمّزة «CT-120»', 'بدر المعلّق: أرفقت نسخة الملحق']]
    )
  })
})
