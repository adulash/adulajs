import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTagKeysSchema } from '../../src/database/schema.js'

/**
 * Additive (#121): tags compare on a normalized key, and existing tags that differ only by
 * harakat, tatweel, letter case or alef form merge into the oldest, keeping every record.
 */
export default class TagKeys extends BaseSchema {
  async up() {
    await createTagKeysSchema(this.db.getWriteClient())
  }
  async down() {
    throw new Error(
      'AdulaJS migrations are additive. Restore a tested backup instead of rolling back.'
    )
  }
}
