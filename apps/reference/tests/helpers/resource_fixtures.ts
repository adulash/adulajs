import db from '@adonisjs/lucid/services/db'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import attachmentManager from '@jrmc/adonis-attachment/services/main'
import env from '#start/env'
import { attachmentUrl, registerUpload } from 'adula'
import { adula } from '#services/adula'
import type { FixtureContext, ResourceFixture } from '#tests/helpers/resource_contract'

/** A real Drive write plus AdulaJS metadata row, exactly what POST /attachments does. */
async function uploadContract(
  userId: number,
  unique: string,
  target = { resource: 'orders', field: 'contract' }
) {
  const directory = await mkdtemp(join(tmpdir(), 'adula-fixture-'))
  const source = join(directory, 'contract.pdf')
  await writeFile(source, `%PDF-1.4\n% عقد ${unique}\n`)
  try {
    const disk = env.get('DRIVE_DISK')
    const attachment = await attachmentManager.createFromPath(source, 'عقد.pdf')
    attachment.name = `${randomUUID()}.pdf`
    attachment.setOptions({ folder: `resources/${target.resource}/${target.field}`, disk })
    await attachmentManager.write(attachment)
    const path = (attachment.path ?? '').replaceAll('\\', '/')
    const row = await registerUpload(db.connection().getWriteClient(), {
      disk,
      path,
      name: attachment.name,
      originalName: 'عقد.pdf',
      size: attachment.size,
      mimeType: 'application/pdf',
      extname: 'pdf',
      data: { ...attachment.toObject(), path },
      uploadedBy: userId,
      ...target,
    })
    return {
      id: row.id,
      summary: {
        id: row.id,
        name: 'عقد.pdf',
        size: row.size,
        mimeType: 'application/pdf',
        url: attachmentUrl(row.id),
        preview: 'pdf',
      },
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function parentOrder({ userId, orgUnitId, unique }: FixtureContext) {
  const runtime = adula()
  const actor = await runtime.actors.load(userId)
  return runtime.resources.save('orders', actor, { orgUnitId, notes: `طلب مرتبط ${unique}` })
}

export const resourceFixtures: Record<string, ResourceFixture> = {
  customers: ({ unique }) => ({
    input: { name: `عميل ${unique}`, email: 'customer@example.test' },
    expected: { name: `عميل ${unique}`, email: 'customer@example.test' },
    update: { name: `عميل محدث ${unique}`, email: 'updated@example.test' },
    updated: { name: `عميل محدث ${unique}`, email: 'updated@example.test' },
  }),
  orders: async ({ userId, unique }) => {
    const runtime = adula()
    const actor = await runtime.actors.load(userId)
    const customer = await runtime.resources.save('customers', actor, {
      name: `عميل الطلب ${unique}`,
    })
    await db
      .connection()
      .getWriteClient()('lookups')
      .insert({
        group: 'order_status',
        key: 'contract_open',
        label_ar: 'مفتوح للاختبار',
        label_en: 'Contract open',
      })
      .onConflict(['group', 'key'])
      .ignore()
    const values = {
      customerId: customer.id,
      total: '9007199254740993',
      status: 'contract_open',
      notes: `طلب ${unique}`,
      issuedAt: '2026-09-18',
      internalNote: `ملاحظة خاصة ${unique}`,
    }
    const contract = await uploadContract(userId, unique)
    const replacement = await uploadContract(userId, `${unique}-replacement`)
    return {
      input: {
        ...values,
        contract: contract.id,
        lines: [{ description: 'بند اختباري', quantity: 2 }],
      },
      expected: { ...values, contract: contract.summary },
      stored: { contract: contract.id },
      inline: { lines: [{ description: 'بند اختباري', quantity: 2 }] },
      update: { ...values, notes: `طلب محدث ${unique}`, contract: replacement.id, lines: [] },
      updated: { ...values, notes: `طلب محدث ${unique}`, contract: replacement.summary },
      updatedStored: { contract: replacement.id },
      updatedInline: { lines: [{ description: 'بند اختباري', quantity: 2 }] },
    }
  },
  order_lines: async (context) => {
    const order = await parentOrder(context)
    const values = { orderId: order.id, description: `بند ${context.unique}`, quantity: 2 }
    return {
      input: values,
      expected: values,
      update: { ...values, quantity: 3 },
      updated: { ...values, quantity: 3 },
    }
  },
  order_receipts: async ({ userId, unique }) => {
    const scan = await uploadContract(userId, unique, {
      resource: 'order_receipts',
      field: 'scan',
    })
    const values = { reference: `إيصال ${unique}` }
    return {
      input: { ...values, scan: scan.id },
      expected: { ...values, scan: scan.summary },
      stored: { scan: scan.id },
    }
  },
  order_documents: async ({ userId, unique }) => {
    // Several files in order: the update reorders, removes one and adds another (ADR 047).
    const target = { resource: 'order_documents', field: 'files' }
    const first = await uploadContract(userId, `${unique}-1`, target)
    const second = await uploadContract(userId, `${unique}-2`, target)
    const third = await uploadContract(userId, `${unique}-3`, target)
    const values = { title: `مستند ${unique}` }
    return {
      input: { ...values, files: [first.id, second.id] },
      expected: { ...values, files: [first.summary, second.summary] },
      stored: { files: [first.id, second.id] },
      update: { ...values, files: [third.id, second.id] },
      updated: { ...values, files: [third.summary, second.summary] },
      updatedStored: { files: [third.id, second.id] },
    }
  },
  order_deliveries: async (context) => {
    const order = await parentOrder(context)
    const values = { orderId: order.id, recipient: `مستلم ${context.unique}` }
    return {
      input: values,
      expected: values,
      update: { ...values, recipient: `مستلم محدث ${context.unique}` },
      updated: { ...values, recipient: `مستلم محدث ${context.unique}` },
    }
  },
  order_inspections: async (context) => {
    // The writer is an active member of the record's unit, so it is an eligible inspector.
    const values = { inspector: context.userId, findings: `ملاحظات ${context.unique}` }
    return {
      input: values,
      expected: values,
      update: { ...values, findings: `ملاحظات محدثة ${context.unique}` },
      updated: { ...values, findings: `ملاحظات محدثة ${context.unique}` },
    }
  },
  tasks: async (context) => {
    const order = await parentOrder(context)
    const values = { title: `مهمة ${context.unique}`, orderId: order.id, done: false }
    return {
      input: values,
      expected: values,
      update: { ...values, done: true },
      updated: { ...values, done: true },
    }
  },
  leave_requests: async (context) => {
    // adula:install seeds the module lookups; the contract adds the row it needs itself.
    await db
      .connection()
      .getWriteClient()('lookups')
      .insert({
        group: 'leave_request_status',
        key: 'pending',
        label_ar: 'قيد المراجعة',
        label_en: 'Pending',
      })
      .onConflict(['group', 'key'])
      .ignore()
    const values = {
      employee: context.userId,
      startDate: '2026-11-01',
      endDate: '2026-11-05',
      facility: await facilityUnder(context.orgUnitId, context.unique),
      reason: `إجازة سنوية ${context.unique}`,
      status: 'pending',
    }
    return {
      input: values,
      expected: values,
      update: { ...values, endDate: '2026-11-07' },
      updated: { ...values, endDate: '2026-11-07' },
    }
  },
  // A category is retired by clearing `active` (#116).
  supply_categories: ({ unique }) => ({
    input: { name: `فئة ${unique}`, active: true },
    expected: { name: `فئة ${unique}`, active: true },
    update: { name: `فئة محدثة ${unique}`, active: false },
    updated: { name: `فئة محدثة ${unique}`, active: false },
  }),
  // Every 2.2 field type: canonical values are what the server stores and returns (ADR 045).
  suppliers: async ({ userId, orgUnitId, unique }) => {
    const runtime = adula()
    const actor = await runtime.actors.load(userId)
    const category = await runtime.resources.save('supply_categories', actor, {
      name: `فئة المورد ${unique}`,
      orgUnitId,
    })
    const code = `SUP-${String(++supplierCodes % 10000).padStart(4, '0')}`
    const common = { code, name: `مورد ${unique}`, website: 'https://supplier.example' }
    return {
      input: {
        ...common,
        kind: 'local',
        commercialRegister: '1010123456',
        country: 'ألمانيا',
        email: ' Sales@Supplier.Example ',
        phone: '٠٥٠ ١٢٣-٤٥٦٧',
        creditLimit: '250000',
        paymentTermsDays: 45,
        discountRate: 2.5,
        rating: '4',
        paymentMethods: ['cheque', 'bank', 'cheque'],
        categories: [Number(category.id)],
        primaryCategory: Number(category.id),
      },
      expected: {
        ...common,
        kind: 'local',
        commercialRegister: '1010123456',
        // Hidden for a local supplier: ignored and stored as null.
        country: null,
        email: 'sales@supplier.example',
        phone: '0501234567',
        creditLimit: '250000',
        paymentTermsDays: 45,
        discountRate: '2.50',
        rating: '4.0',
        paymentMethods: ['bank', 'cheque'],
        categories: [Number(category.id)],
        primaryCategory: Number(category.id),
      },
      update: {
        ...common,
        kind: 'international',
        country: 'ألمانيا',
        commercialRegister: '1010123456',
        paymentMethods: ['cash'],
        categories: [],
        primaryCategory: Number(category.id),
      },
      updated: {
        ...common,
        kind: 'international',
        country: 'ألمانيا',
        // Hidden by visibleWhen: stored as null whatever was submitted.
        commercialRegister: null,
        paymentMethods: ['cash'],
        categories: [],
        primaryCategory: Number(category.id),
      },
    }
  },
  // The next review may not be in the past (#115): a day well after today in any zone.
  facility_profiles: async ({ orgUnitId, unique }) => {
    const unit = await facilityUnder(orgUnitId, unique)
    const values = { tradeName: `منشأة ${unique}`, beds: 20, licenseExpiry: '2027-06-30' }
    return {
      input: { ...values, orgUnitId: unit },
      expected: values,
      // The unit stays the one the profile was created for (E_PROFILE_UNIT_FIXED otherwise).
      update: { ...values, beds: 25, orgUnitId: unit },
      updated: { ...values, beds: 25 },
    }
  },
  supplier_evaluations: async ({ userId, orgUnitId, unique }) => {
    const runtime = adula()
    const actor = await runtime.actors.load(userId)
    const supplier = await runtime.resources.save('suppliers', actor, {
      code: `SUP-${String(++supplierCodes % 10000).padStart(4, '0')}`,
      name: `مورد مقيَّم ${unique}`,
      commercialRegister: '1010123456',
      orgUnitId,
    })
    const review = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)
    const values = {
      supplierId: Number(supplier.id),
      evaluatedOn: '2026-01-15',
      nextReviewOn: review,
      notes: `تقييم ${unique}`,
    }
    return {
      input: values,
      expected: values,
      update: { ...values, notes: `تقييم محدث ${unique}` },
      updated: { ...values, notes: `تقييم محدث ${unique}` },
    }
  },
  // Optional scope parents (#132): the supplier decides the unit; the client sends none.
  supplier_visits: async ({ userId, orgUnitId, unique }) => {
    const runtime = adula()
    const actor = await runtime.actors.load(userId)
    const category = await runtime.resources.save('supply_categories', actor, {
      name: `فئة الزيارة ${unique}`,
      orgUnitId,
    })
    const supplier = await runtime.resources.save('suppliers', actor, {
      code: `SUP-${String(++supplierCodes % 10000).padStart(4, '0')}`,
      name: `مورد الزيارة ${unique}`,
      commercialRegister: '1010123456',
      orgUnitId,
    })
    const values = {
      supplierId: Number(supplier.id),
      categoryId: Number(category.id),
      purpose: `زيارة ${unique}`,
    }
    return {
      input: values,
      expected: { ...values, orgUnitId },
      update: { ...values, purpose: `زيارة محدثة ${unique}` },
      updated: { ...values, purpose: `زيارة محدثة ${unique}` },
    }
  },
  // The related columns consumer (ADR 062): an employee file, and a leave linked to one.
  staff_files: ({ orgUnitId, unique }) => {
    const values = { name: `موظف ${unique}`, jobTitle: 'محاسب', phone: '+966500000001' }
    return {
      input: { ...values, orgUnitId },
      expected: values,
      update: { ...values, orgUnitId, jobTitle: 'محاسب أول' },
      updated: { ...values, jobTitle: 'محاسب أول' },
    }
  },
  // A person profile holds one live record per person (ADR 058 §7): each contract record gets
  // its own person, a member of the contract's unit so the user field may choose them.
  staff_profiles: async ({ orgUnitId, unique }) => {
    const knex = db.connection().getWriteClient()
    const [person] = await knex('users')
      .insert({
        full_name: `شخص ${unique}`,
        sign_in_enabled: false,
        created_at: new Date(),
        updated_at: new Date(),
      })
      .returning('id')
    await knex('user_org_units').insert({ user_id: person.id, org_unit_id: orgUnitId })
    const values = { jobTitle: 'ممرض', licenseNo: `L-${unique}`, hiredOn: '2026-01-15' }
    return {
      input: { ...values, person: Number(person.id) },
      expected: { ...values, person: Number(person.id) },
      // The person stays the one the profile was created for (E_PROFILE_PERSON_FIXED).
      update: { ...values, person: Number(person.id), jobTitle: 'ممرض أول' },
      updated: { ...values, person: Number(person.id), jobTitle: 'ممرض أول' },
    }
  },
  staff_leaves: async ({ userId, orgUnitId, unique }) => {
    const runtime = adula()
    const actor = await runtime.actors.load(userId)
    const employee = await runtime.resources.save('staff_files', actor, {
      name: `موظف مجاز ${unique}`,
      jobTitle: 'ممرض',
      orgUnitId,
    })
    const values = { employee: Number(employee.id), startsOn: '2026-12-20', days: 3 }
    // The response carries the related column the writer may read (ADR 062).
    return { input: values, expected: { ...values, 'employee.jobTitle': 'ممرض' } }
  },
}
/**
 * A unit profile holds one live record per unit of its types (ADR 057 §2): each contract
 * record gets its own facility under the contract's unit, so the writer's scope covers it.
 */
async function facilityUnder(orgUnitId: number, unique: string) {
  const knex = db.connection().getWriteClient()
  const parent = await knex('org_units').where('id', orgUnitId).first('path')
  const [unit] = await knex('org_units')
    .insert({
      name: `منشأة العقد ${unique}`,
      type: 'facility',
      parent_id: orgUnitId,
      path: `${parent.path}.f${unique.replaceAll('-', '_')}`,
    })
    .returning('id')
  await knex('org_units')
    .where('id', unit.id)
    .update({ path: `${parent.path}.${unit.id}` })
  return Number(unit.id)
}
/** Supplier codes are unique per unit; the contract creates several in one unit. */
let supplierCodes = Math.floor(Math.random() * 5000)
