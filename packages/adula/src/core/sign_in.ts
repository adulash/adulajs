/**
 * A user row as the framework and the project read it: the column names of the `users`
 * table or the camel-case properties of the project's model.
 */
export type SignInState = {
  disabled_at?: unknown
  disabledAt?: unknown
  sign_in_enabled?: unknown
  signInEnabled?: unknown
}

/**
 * Whether a person may sign in and act (ADR 058): not disabled, and sign-in not stopped.
 * A project that has not run the `sign_in_enabled` migration has no such column, and
 * every active user may sign in, as before.
 */
export function canSignIn(user: SignInState | null | undefined): boolean {
  if (!user) return false
  const disabled = user.disabledAt ?? user.disabled_at
  if (disabled !== null && disabled !== undefined) return false
  const enabled = user.signInEnabled ?? user.sign_in_enabled
  return enabled === undefined || enabled === null || enabled === true
}

/**
 * SQL that reads `sign_in_enabled` of the users row `alias` even when the column does not
 * exist yet (a project that has not copied the migration): true then.
 */
export function signInEnabledSql(alias: string) {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error(`Invalid users alias: ${alias}`)
  return `coalesce((to_jsonb(${alias}) ->> 'sign_in_enabled')::boolean, true)`
}
