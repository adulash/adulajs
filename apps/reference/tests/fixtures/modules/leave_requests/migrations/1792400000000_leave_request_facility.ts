import { BaseSchema } from '@adonisjs/lucid/schema'
import { alterResourceTable } from 'adula'

// A leave request's facility: the organization unit itself, restricted on delete (ADR 057 §4).
// Immutable once it has run; later definition changes get a new migration.
export default class extends BaseSchema {
  async up() {
    await alterResourceTable(this.db.getWriteClient(), 'leave_requests', {
      fields: {
        facility: {
          type: 'orgUnit',
          types: ['facility'],
          label: { ar: 'المنشأة', en: 'Facility' },
        },
      },
    })
  }
  async down() {
    throw new Error('Use an expand/contract migration or restore a backup')
  }
}
