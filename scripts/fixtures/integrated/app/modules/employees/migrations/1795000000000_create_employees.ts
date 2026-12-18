import { BaseSchema } from '@adonisjs/lucid/schema'
import { createResourceTable } from 'adula'

// Immutable initial schema snapshot of the approved `employees` definition. A person profile
// carries its one-per-person index (ADR 058 §7).
export default class extends BaseSchema {
  async up() {
    await createResourceTable(this.db.getWriteClient(), {
      name: 'employees',
      scoped: false,
      personProfile: true,
      fields: {
        person: { type: 'user', required: true, label: { ar: 'الشخص', en: 'Person' } },
        employeeNo: {
          type: 'string',
          required: true,
          unique: true,
          label: { ar: 'الرقم الوظيفي', en: 'Employee number' },
        },
        jobTitle: { type: 'string', label: { ar: 'المسمى الوظيفي', en: 'Job title' } },
        facility: {
          type: 'orgUnit',
          types: ['facility'],
          required: true,
          label: { ar: 'المنشأة', en: 'Facility' },
        },
        hiredOn: { type: 'date', label: { ar: 'تاريخ التعيين', en: 'Hired on' } },
      },
    })
  }
  async down() {
    throw new Error('Use an expand/contract migration or restore a backup')
  }
}
