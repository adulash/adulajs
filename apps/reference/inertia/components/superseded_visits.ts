import { HttpCancelledError, interceptors } from '@inertiajs/core'

let registered = false
let watching = false
/** Counts the history moves («رجوع», «تقدم») of this page view. */
let historyMoves = 0

/** Ends a page swap that a history move overtook; Inertia treats it as a cancelled visit. */
class SupersededPageError extends HttpCancelledError {}

function watchHistory() {
  if (watching || typeof window === 'undefined') return
  watching = true
  // Inertia's own entries carry a state; a bare anchor move (state null) restores no page.
  window.addEventListener('popstate', (event) => {
    if (event.state !== null) historyMoves++
  })
  // A restore that a second «رجوع» overtook rejects inside Inertia's popstate handler, which
  // nothing awaits: the later restore shows the right page, so the rejection is expected.
  window.addEventListener('unhandledrejection', (event) => {
    if (event.reason instanceof SupersededPageError) event.preventDefault()
  })
}

/**
 * Drops the response of an async visit (deferred props, a partial reload, a poll) once the
 * address it reloaded is no longer the one the user is on (#264).
 *
 * Inertia cancels async visits when «رجوع» restores a page, but not one whose response has
 * already arrived: it checks that the page is still the one it reloaded before it awaits the
 * response interceptors, so a back navigation in between swapped the old page in again and
 * pushed its address over the restored one. The user saw the record they had just left. The
 * browser's address changes as soon as the history moves, before Inertia restores the page,
 * so a response for another address belongs to a superseded visit; ending it as cancelled
 * leaves the page and the history alone.
 *
 * The guest layout calls it when it is first imported, before the application starts. The
 * interceptor reaches the router only when the application's `@inertiajs/core` is the copy
 * its `@inertiajs/react` runs on.
 */
export function dropSupersededResponses() {
  watchHistory()
  if (registered) return
  registered = true
  interceptors.onVisitResponse((visit, response) => {
    if (visit.async && !visit.prefetch && visit.url.pathname !== window.location.pathname)
      throw new HttpCancelledError('The page this visit reloaded was left', visit.url.href)
    return response
  })
}

/**
 * Wraps `createInertiaApp`'s `resolve` so a page whose component finished loading after the
 * user moved through the history is not shown (#280).
 *
 * A response that passed `dropSupersededResponses` still loads its page component before
 * Inertia writes the history. When «رجوع» lands during that load, Inertia restores the earlier
 * page, then the stale swap resumes and pushes its page over it. The wrapper notes the history
 * moves when a resolve starts and, if one happened before the component is ready, fails it as
 * a cancelled visit: the visit ends and the restored page and history stay.
 */
export function dropSupersededPages<Args extends unknown[], Component>(
  resolve: (...args: Args) => Component | Promise<Component>
): (...args: Args) => Promise<Component> {
  watchHistory()
  return async (...args) => {
    const moves = historyMoves
    const component = await resolve(...args)
    if (historyMoves !== moves)
      throw new SupersededPageError(
        'The history moved while this page loaded',
        typeof window === 'undefined' ? '' : window.location.href
      )
    return component
  }
}
