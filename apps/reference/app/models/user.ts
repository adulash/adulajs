import { UserSchema } from '#database/schema'
import hash from '@adonisjs/core/services/hash'
import { beforeSave } from '@adonisjs/lucid/orm'
import type { LucidModel } from '@adonisjs/lucid/types/model'
import { compose } from '@adonisjs/core/helpers'
import { withAuthFinder } from '@adonisjs/auth/mixins/lucid'
import { DbAccessTokensProvider } from '@adonisjs/auth/access_tokens'

export default class User extends compose(UserSchema, withAuthFinder(hash)) {
  /** Personal API tokens; they act with the owner's current roles and scope. */
  static accessTokens = DbAccessTokensProvider.forModel(User, {
    prefix: 'adula_',
    table: 'auth_access_tokens',
    type: 'api_token',
    tokenSecretLength: 40,
  })

  /**
   * The sign-in e-mail and password hash. A person without sign-in may have neither
   * (ADR 058), but the users_sign_in_credentials check keeps both for anyone who can sign
   * in, and the model is read for signed-in users. Read persons through UsersAdmin.
   */
  declare email: string
  declare password: string

  /**
   * Password sign-in finds only people who can sign in (ADR 058): a person without
   * sign-in, or with sign-in stopped, is answered like an unknown e-mail, which still
   * hashes the password so timing reveals nothing.
   */
  static findForAuth<T extends LucidModel>(
    this: T,
    uids: string[],
    value: string
  ): Promise<InstanceType<T> | null> {
    return this.query()
      .where('sign_in_enabled', true)
      .whereNotNull('password')
      .where((query) => {
        for (const uid of uids) query.orWhere(uid, value)
      })
      .limit(1)
      .first() as Promise<InstanceType<T> | null>
  }

  /** E-mail is a case-insensitive identity (unique index on lower(email)). */
  @beforeSave()
  static normalizeEmail(user: User) {
    if (user.$dirty.email && user.email) user.email = user.email.trim().toLowerCase()
  }

  get initials() {
    const [first, last] = this.fullName ? this.fullName.split(' ') : (this.email ?? '').split('@')
    if (first && last) {
      return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase()
    }
    return `${first.slice(0, 2)}`.toUpperCase()
  }
}
