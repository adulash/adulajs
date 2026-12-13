import { BaseSchema } from '@adonisjs/lucid/schema'
import { createOrgUnitCodeSchema } from '../../src/database/schema.js'

export default class OrgUnitCode extends BaseSchema {
  async up() {
    await createOrgUnitCodeSchema(this.db.getWriteClient())
  }
  async down() {
    throw new Error(
      'AdulaJS migrations are additive. Restore a tested backup instead of rolling back.'
    )
  }
}
