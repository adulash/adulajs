import { BaseSchema } from '@adonisjs/lucid/schema'
import { createResourceTable } from 'adula'

// Immutable initial schema snapshot. A unit profile carries its one-per-unit index.
export default class extends BaseSchema {
  async up() {
    await createResourceTable(this.db.getWriteClient(), {
      name: 'facility_profiles',
      scoped: true,
      orgUnitProfile: {},
      fields: {
        tradeName: { type: 'string', label: { ar: 'الاسم التجاري', en: 'Trade name' } },
        beds: { type: 'integer', label: { ar: 'عدد الأسرّة', en: 'Beds' } },
        licenseExpiry: { type: 'date', label: { ar: 'انتهاء الترخيص', en: 'License expiry' } },
      },
    })
  }
  async down() {
    throw new Error('Use an expand/contract migration or restore a backup')
  }
}
