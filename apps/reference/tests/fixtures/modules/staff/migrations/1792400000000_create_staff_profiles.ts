import { BaseSchema } from '@adonisjs/lucid/schema'
import { createResourceTable } from 'adula'

// Immutable initial schema snapshot. A person profile carries its one-per-person index.
export default class extends BaseSchema {
  async up() {
    await createResourceTable(this.db.getWriteClient(), {
      name: 'staff_profiles',
      scoped: false,
      personProfile: true,
      fields: {
        person: { type: 'user', required: true, label: { ar: 'الشخص', en: 'Person' } },
        jobTitle: { type: 'string', label: { ar: 'المسمى الوظيفي', en: 'Job title' } },
        licenseNo: { type: 'string', label: { ar: 'رقم الترخيص', en: 'License number' } },
        hiredOn: { type: 'date', label: { ar: 'تاريخ التعيين', en: 'Hired on' } },
      },
    })
  }
  async down() {
    throw new Error('Use an expand/contract migration or restore a backup')
  }
}
