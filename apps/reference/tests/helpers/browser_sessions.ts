import type { ApplicationService } from '@adonisjs/core/types'
import type { PluginFn } from '@japa/runner/types'
import type { BrowserContext } from 'playwright'
import { decoratorsCollection } from '@japa/browser-client'
import type { SessionData } from '@adonisjs/session/types'

/** What a guard's `authenticateAsClient` gives the test client. */
type ClientData = {
  headers?: Record<string, unknown>
  cookies?: Record<string, string>
  session?: SessionData
}

/**
 * Makes switching the signed-in user of a browser context deterministic. Registered after
 * `authBrowserClient`, so its definitions replace those of each new context.
 *
 * - `loginAs` (and `withGuard(name).loginAs`) returns once the session cookie is in the
 *   context and the session is stored. @adonisjs/auth 10.1.0 calls `context.setSession()`
 *   without awaiting it, so the `visit()` that follows could start before the cookie was
 *   added: the first request went out without it and the page answered as a guest
 *   (dialog_urls, overview shard flakes).
 * - `clearCookies` first closes the context's pages. A page of the previous user kept running
 *   in the background (the bell's realtime subscription, a deferred prop); its answer, sent
 *   without a cookie, set a new guest session cookie after the next `loginAs`, and the next
 *   user's page opened signed out.
 */
export function deterministicBrowserSessions(app: ApplicationService): PluginFn {
  return async () => {
    const auth = await app.container.make('auth.manager')
    const signIn = async (
      context: BrowserContext,
      guardName: string | undefined,
      args: unknown[]
    ) => {
      const client = auth.createAuthenticatorClient()
      const guard = guardName ? client.use(guardName as never) : client.use()
      const authenticate = guard.authenticateAsClient as (
        ...values: unknown[]
      ) => Promise<ClientData>
      const data = await authenticate.call(guard, ...args)
      if (data.headers)
        throw new Error(`Cannot use the "${guard.driverName}" guard with the browser client`)
      for (const [name, value] of Object.entries(data.cookies ?? {}))
        await context.setCookie(name, value)
      if (data.session) await context.setSession(data.session)
    }
    decoratorsCollection.register({
      context(context) {
        context.loginAs = (...args: unknown[]) => signIn(context, undefined, args)
        context.withGuard = ((guardName: string) => ({
          loginAs: (...args: unknown[]) => signIn(context, guardName, args),
        })) as BrowserContext['withGuard']
        const clearCookies = context.clearCookies.bind(context)
        context.clearCookies = async (...args: Parameters<typeof clearCookies>) => {
          // A page that already crashed or closed has nothing left to send.
          await Promise.all(context.pages().map((page) => page.close().catch(() => {})))
          return clearCookies(...args)
        }
      },
    })
  }
}
