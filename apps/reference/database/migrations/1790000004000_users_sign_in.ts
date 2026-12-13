import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Additive (ADR 058): sign-in becomes a property of the person. Every existing user keeps
 * sign-in; a person added without it may have no e-mail or password, and the check keeps
 * both required for anyone who may sign in. No row is rewritten.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.boolean('sign_in_enabled').notNullable().defaultTo(true)
    })
    this.defer(async (db) => {
      const invalid = await db.rawQuery(
        'SELECT id FROM users WHERE sign_in_enabled AND (email IS NULL OR password IS NULL) LIMIT 5'
      )
      if (invalid.rows.length)
        throw new Error(
          `Users ${invalid.rows
            .map((row: { id: number }) => row.id)
            .join(
              ', '
            )} may sign in without an e-mail or password. Fix them, then rerun this migration.`
        )
      await db.rawQuery('ALTER TABLE users ALTER COLUMN email DROP NOT NULL')
      await db.rawQuery('ALTER TABLE users ALTER COLUMN password DROP NOT NULL')
      await db.rawQuery(
        'ALTER TABLE users ADD CONSTRAINT users_sign_in_credentials CHECK (NOT sign_in_enabled OR (email IS NOT NULL AND password IS NOT NULL))'
      )
    })
  }
  async down() {
    throw new Error('Use an expand/contract migration')
  }
}
