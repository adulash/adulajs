import { test } from '@japa/runner'
import { errors as vineErrors } from '@vinejs/vine'
import {
  ImportBatches,
  ResourceRegistry,
  ResourceService,
  createResourceTable,
  defineResource,
  type Field,
} from '../index.js'
import { db, setup, admin } from './helpers.js'
import { ace } from './helpers/actors.js'

// #116: an order may only newly choose an active item; older orders keep a retired one.
const item = defineResource({
  name: 'choice_items',
  label: { ar: 'الأصناف' },
  scoped: false,
  fields: {
    // Searchable, so the options can be searched.
    name: { type: 'string', required: true, searchable: true, label: { ar: 'الاسم' } },
    active: { type: 'boolean', default: true, label: { ar: 'نشط' } },
  },
  list: ['name', 'active'],
  form: ['name', 'active'],
  show: ['name', 'active'],
  title: ['name'],
  actions: ['view', 'create', 'update', 'delete'],
})
const order = defineResource({
  name: 'choice_orders',
  label: { ar: 'الطلبات' },
  scoped: false,
  fields: {
    note: { type: 'string', label: { ar: 'ملاحظة' } },
    item: {
      type: 'belongsTo',
      resource: 'choice_items',
      required: true,
      choices: { where: { active: true } },
      label: { ar: 'الصنف' },
    },
  },
  list: ['note', 'item'],
  form: ['note', 'item'],
  show: ['note', 'item'],
  actions: ['view', 'create', 'update', 'delete'],
})
// The current user may only newly choose the items they added.
const handover = defineResource({
  name: 'choice_handovers',
  label: { ar: 'التسليمات' },
  scoped: false,
  fields: {
    item: {
      type: 'belongsTo',
      resource: 'choice_items',
      choices: { where: { createdBy: '$actor.id' } },
      label: { ar: 'الصنف' },
    },
  },
  list: ['item'],
  form: ['item'],
  show: ['item'],
  actions: ['view', 'create', 'update'],
})
// An amended copy is a new record, so its links are new choices too.
const document = defineResource({
  name: 'choice_documents',
  label: { ar: 'المستندات' },
  scoped: false,
  submittable: true,
  fields: {
    item: {
      type: 'belongsTo',
      resource: 'choice_items',
      required: true,
      choices: { where: { active: true } },
      label: { ar: 'الصنف' },
    },
  },
  list: ['item'],
  form: ['item'],
  show: ['item'],
  actions: ['view', 'create', 'update', 'submit', 'cancel', 'amend'],
})
const registry = new ResourceRegistry().register([
  {
    name: 'choices',
    label: { ar: 'الخيارات' },
    dependsOn: [],
    resources: [item, order, handover, document],
  },
])
const service = new ResourceService(db, registry)

/** The `{ field, rule }` pairs of a validation failure, or undefined for any other outcome. */
async function refusal(write: () => Promise<unknown>) {
  try {
    await write()
  } catch (error) {
    if (error instanceof vineErrors.E_VALIDATION_ERROR)
      return {
        status: error.status,
        errors: (error.messages as { field: string; rule: string }[]).map(({ field, rule }) => ({
          field,
          rule,
        })),
      }
    throw error
  }
  return undefined
}

test.group('belongsTo choices (#116)', (group) => {
  let live: number
  let retired: number
  group.setup(async () => {
    await setup()
    for (const resource of [item, order, handover, document])
      await createResourceTable(db, resource)
    const pen = await service.save(item.name, admin, { name: 'قلم' })
    const notebook = await service.save(item.name, admin, { name: 'دفتر' })
    live = Number(pen.id)
    retired = Number(notebook.id)
  })

  test('the options list only targets that match, also when searched', async ({ assert }) => {
    const linked = await service.save(order.name, admin, { item: retired })
    await service.save(item.name, admin, { name: 'دفتر', active: false }, retired)
    const options = await service.relationOptions(order.name, 'item', admin)
    assert.deepEqual(
      options.data.map((option) => option.value),
      [String(live)]
    )
    const searched = await service.relationOptions(order.name, 'item', admin, { search: 'دفتر' })
    assert.deepEqual(searched.data, [])
    // The create form offers the active item only, and it is the single choice: preselected.
    const create = await service.editor(order.name, admin)
    assert.deepEqual(
      create.options.item.map((option) => option.value),
      [String(live)]
    )
    assert.deepEqual(create.defaults, { item: live })
    // A requested default outside the choices is dropped instead of prefilled.
    const requested = await service.editor(order.name, admin, undefined, {
      defaults: { item: String(retired) },
    })
    assert.deepEqual(requested.defaults, { item: live })
    // The order already linked to the retired item still shows it, labelled, as its value.
    const edit = await service.editor(order.name, admin, Number(linked.id))
    assert.deepEqual(
      edit.options.item.map((option) => [option.value, option.label]),
      [
        [String(live), 'قلم'],
        [String(retired), 'دفتر'],
      ]
    )
    // Filters and reads are not limited: the target list still has both items.
    const all = await service.list(item.name, admin)
    assert.lengthOf(all.data, 2)
  })

  test('a new or changed link to a target outside the choices is 422 on the field', async ({
    assert,
  }) => {
    const created = await refusal(() => service.save(order.name, admin, { item: retired }))
    assert.deepEqual(created, { status: 422, errors: [{ field: 'item', rule: 'choice' }] })
    const kept = await service.save(order.name, admin, { item: live, note: 'أ' })
    const changed = await refusal(() =>
      service.save(order.name, admin, { item: retired, note: 'أ' }, Number(kept.id))
    )
    assert.deepEqual(changed, { status: 422, errors: [{ field: 'item', rule: 'choice' }] })
    // Module code may keep a historical link (owner decision, 2.5.0).
    const system = await service.systemSave(order.name, { item: retired }, undefined, {
      actorId: 1,
    })
    assert.equal(system.item, retired)
  })

  test('an order linked to a retired item still saves unchanged', async ({ assert }) => {
    // Linked before the item was retired.
    const old = await service.save(order.name, admin, { item: live, note: 'قديم' })
    const id = Number(old.id)
    await db(order.name).where('id', id).update({ item: retired })
    const saved = await service.save(order.name, admin, { item: retired, note: 'محدث' }, id)
    assert.equal(saved.item, retired)
    assert.equal(saved.note, 'محدث')
    // Moving it to an active item is allowed; moving back is a newly chosen retired item.
    await service.save(order.name, admin, { item: live, note: 'محدث' }, id)
    const back = await refusal(() =>
      service.save(order.name, admin, { item: retired, note: 'محدث' }, id)
    )
    assert.deepEqual(back?.errors, [{ field: 'item', rule: 'choice' }])
  })

  test("'$actor.id' limits the choices to the current user's records", async ({ assert }) => {
    const keeper = ace({ id: 2 })
    const mine = await service.save(item.name, keeper, { name: 'مفتاح' })
    const options = await service.relationOptions(handover.name, 'item', keeper)
    assert.deepEqual(
      options.data.map((option) => option.value),
      [String(mine.id)]
    )
    const others = await service.relationOptions(handover.name, 'item', admin)
    assert.notInclude(
      others.data.map((option) => option.value),
      String(mine.id)
    )
    await service.save(handover.name, keeper, { item: Number(mine.id) })
    const refused = await refusal(() =>
      service.save(handover.name, admin, { item: Number(mine.id) })
    )
    assert.deepEqual(refused?.errors, [{ field: 'item', rule: 'choice' }])
    const foreign = await refusal(() => service.save(handover.name, keeper, { item: live }))
    assert.deepEqual(foreign?.errors, [{ field: 'item', rule: 'choice' }])
  })

  test('an import keeps a link outside the choices', async ({ assert }) => {
    const imports = new ImportBatches(db, registry, service, { load: async () => admin })
    const batch = await imports.create(order.name, admin, {
      fileName: 'orders.csv',
      content: `الصنف,ملاحظة
${retired},مستورد
`,
    })
    assert.deepEqual(batch.mapping, { 0: 'item', 1: 'note' })
    await imports.start(batch.id, admin, batch.mapping)
    const result = await imports.process()
    assert.include(result, { created: 1, failed: 0 })
    const imported = await db(order.name).where('note', 'مستورد').first('item')
    assert.equal(Number(imported.item), retired)
    // A user's own save right after is still limited to the choices.
    const refused = await refusal(() => service.save(order.name, admin, { item: retired }))
    assert.deepEqual(refused?.errors, [{ field: 'item', rule: 'choice' }])
  })

  test('amending a cancelled document refuses a link outside the choices', async ({ assert }) => {
    // Cancels a document linked to a new active item, then retires the item.
    const cancelledWith = async (name: string, active: boolean) => {
      const target = await service.save(item.name, admin, { name })
      const draft = await service.save(document.name, admin, { item: Number(target.id) })
      const id = Number(draft.id)
      const submitted = await service.transition(document.name, id, admin, 'submit', draft.version)
      await service.transition(document.name, id, admin, 'cancel', submitted.version)
      if (!active) await db(item.name).where('id', Number(target.id)).update({ active: false })
      return { id, target: Number(target.id) }
    }
    const kept = await cancelledWith('مسطرة', true)
    const copy = await service.amend(document.name, kept.id, admin)
    assert.equal(copy.item, kept.target)
    const stale = await cancelledWith('ممحاة', false)
    const refused = await refusal(() => service.amend(document.name, stale.id, admin))
    assert.deepEqual(refused, { status: 422, errors: [{ field: 'item', rule: 'choice' }] })
    // Nothing was copied.
    const copies = await db(document.name).where('amended_from_id', stale.id).select('id')
    assert.lengthOf(copies, 0)
  })

  test('choices are checked when the definition is built', async ({ assert }) => {
    const owner = (choices: unknown, type: Field['type'] = 'belongsTo') =>
      defineResource({
        name: 'choice_owners',
        label: { ar: 'مالك' },
        scoped: false,
        fields: {
          link: {
            type,
            resource: 'choice_items',
            choices,
            label: { ar: 'رابط' },
          } as unknown as Field,
        },
        list: ['link'],
        form: ['link'],
        show: ['link'],
        actions: ['view'],
      })
    assert.throws(() => owner({}), /choices must be \{ where/)
    assert.throws(() => owner({ where: { active: true } }, 'manyToMany'), /only belongsTo/)
    const register = (choices: unknown) =>
      new ResourceRegistry().register([
        {
          name: 'choices',
          label: { ar: 'الخيارات' },
          dependsOn: [],
          resources: [item, owner(choices)],
        },
      ])
    assert.throws(() => register({ where: { missing: true } }), /choice_owners\.link: choices/)
    assert.throws(() => register({ where: { active: 'yes' } }), /type mismatch/)
    assert.throws(() => register({ where: { orgPath: '1' } }), /orgPath/)
    assert.doesNotThrow(() =>
      register({ where: { active: { $ne: false }, createdBy: '$actor.id' } })
    )
  })
})
