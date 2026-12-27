import { BaseSchema } from '@adonisjs/lucid/schema'
import { createSavedViewAudiencesSchema } from '../../src/database/schema.js'

/**
 * Additive (#147, ADR 065): a shared saved view may name an audience of roles and units,
 * and publishing one takes the new `share` action. Roles that could share through `update`
 * keep the right, so nobody gains or loses it on upgrade.
 */
export default class SavedViewAudiences extends BaseSchema {
  async up() {
    await createSavedViewAudiencesSchema(this.db.getWriteClient())
  }
  async down() {
    throw new Error(
      'AdulaJS migrations are additive. Restore a tested backup instead of rolling back.'
    )
  }
}
