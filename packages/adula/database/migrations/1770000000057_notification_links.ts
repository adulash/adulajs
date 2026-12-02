import { BaseSchema } from '@adonisjs/lucid/schema'
import { createNotificationLinksSchema } from '../../src/database/schema.js'

export default class NotificationLinks extends BaseSchema {
  async up() {
    await createNotificationLinksSchema(this.db.getWriteClient())
  }
  async down() {
    throw new Error(
      'AdulaJS migrations are additive. Restore a tested backup instead of rolling back.'
    )
  }
}
