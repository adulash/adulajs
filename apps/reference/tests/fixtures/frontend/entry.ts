/// <reference types="vite/client" />
import type { ResolvedComponent } from '@inertiajs/react'

/**
 * A browser test holds the resolution of the record page while `window.__resolveGate` is set
 * (#280): every resolve that starts then counts itself in `held` and waits for `wait`.
 */
type ResolveGate = { held: number; wait: Promise<unknown> }

const recordPage = Object.values(
  import.meta.glob<ResolvedComponent>('../../../inertia/pages/resources/page.tsx')
)[0]

export default {
  ...import.meta.glob<ResolvedComponent>('./pages/**/*.tsx'),
  // Merged after the application's own pages, so it wraps the real record page.
  './pages/resources/page.tsx': async () => {
    const gate = (globalThis as { __resolveGate?: ResolveGate }).__resolveGate
    const page = await recordPage()
    if (gate) {
      gate.held++
      await gate.wait
    }
    return page
  },
} as Record<string, () => Promise<ResolvedComponent>>
