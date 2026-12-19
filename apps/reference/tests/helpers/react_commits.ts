import type { Page } from 'playwright'

/**
 * Counts, per React commit, the list rows that actually rendered (#104). Installed before React
 * loads (`addInitScript`), it is a minimal React DevTools global hook: React announces every
 * commit to `onCommitFiberRoot`, and the script walks the committed tree as React DevTools does
 * (didFiberRender): a component rendered in this commit when it was mounted or carries the
 * PerformedWork flag, and a subtree whose child pointer is unchanged was skipped by React, so it
 * is not entered (its fibers keep flags from an earlier commit).
 *
 * A row is the subtree under the fiber whose props carry `data-row-id` (the `TableRow` of a
 * DataTable row), so the count does not depend on component names.
 */
export const COUNT_ROW_RENDERS = `{
  const PERFORMED_WORK = 1
  // FunctionComponent, ClassComponent, ForwardRef, MemoComponent, SimpleMemoComponent.
  const COMPONENTS = new Set([0, 1, 11, 14, 15])
  const renders = (window.__rowRenders = [])
  const rowOf = (fiber) => {
    const props = fiber.memoizedProps
    return props && typeof props === 'object' && typeof props['data-row-id'] === 'string'
      ? props['data-row-id']
      : null
  }
  const nameOf = (type) =>
    (type && (type.displayName || type.name || nameOf(type.type) || nameOf(type.render))) || '?'
  const walk = (fiber, row, rows, names) => {
    for (let node = fiber; node; node = node.sibling) {
      const own = rowOf(node) ?? row
      const mounted = node.alternate === null
      if (own !== null && COMPONENTS.has(node.tag) && (mounted || (node.flags & PERFORMED_WORK))) {
        rows.add(own)
        names.add(nameOf(node.type))
      }
      // A child pointer shared with the previous tree means React skipped the whole subtree.
      if (node.child && (mounted || node.child !== node.alternate.child)) walk(node.child, own, rows, names)
    }
  }
  let ids = 0
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    isDisabled: false,
    renderers: new Map(),
    inject(renderer) {
      const id = ++ids
      this.renderers.set(id, renderer)
      return id
    },
    onCommitFiberRoot(_id, root) {
      const rows = new Set()
      const names = new Set()
      walk(root.current.child, null, rows, names)
      renders.push({ rows: rows.size, names: [...names] })
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    checkDCE() {},
  }
}`

/** Forgets the commits so far, after waiting for the page to settle. */
export async function resetRowRenders(page: Page) {
  await settle(page)
  await page.evaluate('window.__rowRenders.length = 0')
}

/**
 * Rows rendered since the last reset, summed over every commit (a row rendered in two commits
 * counts twice), once the page has settled.
 */
export async function rowRenders(page: Page) {
  await settle(page)
  const commits = (await page.evaluate('window.__rowRenders')) as {
    rows: number
    names: string[]
  }[]
  return {
    commits: commits.length,
    rows: commits.reduce((sum, commit) => sum + commit.rows, 0),
    /** The components that rendered inside rows, to name the cause when rows render. */
    components: [...new Set(commits.flatMap((commit) => commit.names))],
  }
}

/** Two animation frames and a short pause, so deferred renders and effects have committed. */
async function settle(page: Page) {
  await page.waitForTimeout(300)
  await page.evaluate(
    'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))'
  )
}
