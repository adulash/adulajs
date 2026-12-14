import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Additive (ADR 058 §4): an invitation may name an existing person, whose sign-in its
 * acceptance activates instead of creating a second user.
 */
export default class InvitationPerson extends BaseSchema {
  async up() {
    this.schema.alterTable('user_invitations', (table) => {
      table.integer('user_id').nullable().references('id').inTable('users').onDelete('CASCADE')
      table.index(['user_id'])
    })
  }
  async down() {
    throw new Error(
      'AdulaJS migrations are additive. Restore a tested backup instead of rolling back.'
    )
  }
}
