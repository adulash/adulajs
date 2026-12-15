import { BaseSchema } from '@adonisjs/lucid/schema'
import { createResourceTable } from 'adula'

// Immutable initial schema snapshot of the related columns consumer (ADR 062).
export default class extends BaseSchema {
  async up() {
    const db = this.db.getWriteClient()
    await createResourceTable(db, {
      name: 'staff_files',
      scoped: true,
      fields: {
        name: {
          type: 'string',
          required: true,
          searchable: true,
          label: { ar: 'الاسم', en: 'Name' },
        },
        jobTitle: { type: 'string', label: { ar: 'المسمى الوظيفي', en: 'Job title' } },
        phone: { type: 'phone', label: { ar: 'الهاتف', en: 'Phone' } },
      },
    })
    await createResourceTable(db, {
      name: 'staff_leaves',
      scoped: false,
      fields: {
        employee: {
          type: 'belongsTo',
          resource: 'staff_files',
          required: true,
          label: { ar: 'الموظف', en: 'Employee' },
        },
        startsOn: {
          type: 'date',
          required: true,
          label: { ar: 'تاريخ البداية', en: 'Start date' },
        },
        days: { type: 'integer', required: true, label: { ar: 'عدد الأيام', en: 'Days' } },
      },
    })
  }
  async down() {
    throw new Error('Use an expand/contract migration or restore a backup')
  }
}
