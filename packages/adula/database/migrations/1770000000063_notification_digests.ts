import { BaseSchema } from '@adonisjs/lucid/schema'
import { createNotificationDigestsSchema } from '../../src/database/schema.js'

/**
 * Additive (#298): unread comment notifications of one record are grouped per user. Adds
 * `notifications.digest_key`, `digest_count` and `digest_at`, and a partial unique index on
 * unread groups. Existing notifications keep no key and are not grouped.
 */
export default class NotificationDigests extends BaseSchema {
  async up() {
    await createNotificationDigestsSchema(this.db.getWriteClient())
  }
  async down() {
    throw new Error(
      'AdulaJS migrations are additive. Restore a tested backup instead of rolling back.'
    )
  }
}
