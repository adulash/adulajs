import { BaseSchema } from '@adonisjs/lucid/schema'
import { createResourceTable } from 'adula'

// Immutable initial schema snapshot (#132). Both parents are optional; the unit is derived
// from them, so org_unit_id is never written by the client. Later changes need a new migration.
export default class extends BaseSchema {
  async up() {
    await createResourceTable(this.db.getWriteClient(), {
      name: 'supplier_visits',
      scoped: true,
      fields: {
        supplierId: {
          type: 'belongsTo',
          resource: 'suppliers',
          label: { ar: 'المورد', en: 'Supplier' },
        },
        categoryId: {
          type: 'belongsTo',
          resource: 'supply_categories',
          label: { ar: 'فئة التوريد', en: 'Supply category' },
        },
        purpose: {
          type: 'string',
          label: { ar: 'الغرض من الزيارة', en: 'Purpose' },
          required: true,
        },
      },
    })
  }
  async down() {
    throw new Error('Use an expand/contract migration or restore a backup')
  }
}
