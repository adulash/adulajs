import { BaseSchema } from '@adonisjs/lucid/schema'
import { createResourceTable } from 'adula'

// Immutable initial schema snapshot (#115). The 'today' and function defaults are evaluated
// per create, so the columns carry no default. Later changes require a new migration.
export default class extends BaseSchema {
  async up() {
    await createResourceTable(this.db.getWriteClient(), {
      name: 'supplier_evaluations',
      scoped: true,
      fields: {
        supplierId: {
          type: 'belongsTo',
          resource: 'suppliers',
          label: { ar: 'المورد', en: 'Supplier' },
          required: true,
        },
        evaluatedOn: {
          type: 'date',
          label: { ar: 'تاريخ التقييم', en: 'Evaluation date' },
          required: true,
        },
        nextReviewOn: { type: 'date', label: { ar: 'موعد المراجعة التالية', en: 'Next review' } },
        notes: { type: 'text', label: { ar: 'ملاحظات', en: 'Notes' } },
      },
    })
  }
  async down() {
    throw new Error('Use an expand/contract migration or restore a backup')
  }
}
