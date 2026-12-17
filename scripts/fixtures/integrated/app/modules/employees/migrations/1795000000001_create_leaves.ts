import { BaseSchema } from '@adonisjs/lucid/schema'
import { createResourceTable } from 'adula'

// Immutable initial schema snapshot of the approved `leaves` definition: a leave keeps only
// its employee link, never a copy of the employee's values.
export default class extends BaseSchema {
  async up() {
    await createResourceTable(this.db.getWriteClient(), {
      name: 'leaves',
      scoped: false,
      fields: {
        employee: {
          type: 'belongsTo',
          resource: 'employees',
          required: true,
          label: { ar: 'الموظف', en: 'Employee' },
        },
        startsOn: {
          type: 'date',
          required: true,
          label: { ar: 'تاريخ البداية', en: 'Start date' },
        },
        endsOn: { type: 'date', required: true, label: { ar: 'تاريخ النهاية', en: 'End date' } },
        kind: {
          type: 'lookup',
          group: 'leave_kind',
          required: true,
          label: { ar: 'النوع', en: 'Kind' },
        },
        status: {
          type: 'lookup',
          group: 'leave_status',
          required: true,
          label: { ar: 'الحالة', en: 'Status' },
        },
        notes: { type: 'text', label: { ar: 'ملاحظات', en: 'Notes' } },
      },
    })
  }
  async down() {
    throw new Error('Use an expand/contract migration or restore a backup')
  }
}
