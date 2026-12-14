import { HttpCancelledError, interceptors } from '@inertiajs/core'

let registered = false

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
  if (registered) return
  registered = true
  interceptors.onVisitResponse((visit, response) => {
    if (visit.async && !visit.prefetch && visit.url.pathname !== window.location.pathname)
      throw new HttpCancelledError('The page this visit reloaded was left', visit.url.href)
    return response
  })
}
