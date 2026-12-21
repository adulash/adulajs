import { BaseSchema } from '@adonisjs/lucid/schema'
import { createFollowerLevelsSchema } from '../../src/database/schema.js'

/**
 * Additive (#126): followers gain a level (`all`, `mentions` or `none`). Existing followers
 * keep `all`; an explicit unfollow is kept as `none`, so the user's own comment respects it.
 */
export default class FollowerLevels extends BaseSchema {
  async up() {
    await createFollowerLevelsSchema(this.db.getWriteClient())
  }
  async down() {
    throw new Error(
      'AdulaJS migrations are additive. Restore a tested backup instead of rolling back.'
    )
  }
}
