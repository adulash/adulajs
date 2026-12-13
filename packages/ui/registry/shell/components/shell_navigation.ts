/**
 * One navigation model for every shell layout (ADR 049): the sidebar, its icon rail, the
 * top bar and the small-screen row all render these entries, so they show the same pages
 * and the same permissions. Pure functions only; the shell renders them.
 */

export type ShellLayout = 'sidebar' | 'top'
export type SidebarMode = 'expanded' | 'icons' | 'hidden'

/** A resource link the server permits the user to open (ResourceNavigation). */
export type NavigationLink = {
  name: string
  label: string
  href: string
  module: string
  moduleLabel?: string
  /** An application tab's kind and page icon key (#217); absent on per-resource links. */
  kind?: 'page' | 'resource'
  icon?: string
}

export type ModuleGroup = {
  /** Stable menu-order id: `module.<name>`. */
  id: string
  module: string
  label: string
  links: NavigationLink[]
}

export function isSidebarMode(value: unknown): value is SidebarMode {
  return value === 'expanded' || value === 'icons' || value === 'hidden'
}

/**
 * The layout the user sees: their own choice when the system allows one, otherwise the
 * system's (the sidebar unless an administrator chose the top bar).
 */
export function effectiveLayout(
  system: { layout?: ShellLayout; layoutUserChoice?: boolean } | undefined,
  own: unknown
): ShellLayout {
  if (system?.layoutUserChoice && (own === 'sidebar' || own === 'top')) return own
  return system?.layout === 'top' ? 'top' : 'sidebar'
}

/** Resource links grouped by module, in the server's order. */
export function groupModules(navigation: NavigationLink[]): ModuleGroup[] {
  const groups = new Map<string, ModuleGroup>()
  for (const entry of navigation) {
    let group = groups.get(entry.module)
    if (!group) {
      group = {
        id: `module.${entry.module}`,
        module: entry.module,
        label: entry.moduleLabel ?? entry.module,
        links: [],
      }
      groups.set(entry.module, group)
    }
    group.links.push(entry)
  }
  return [...groups.values()]
}

/**
 * Entries the user ordered come first, in their order; the others keep the default order.
 * Unknown ids, and ids of entries the user may not see, are ignored: they are never among
 * `entries`, so a stored order can never reveal a page.
 */
export function applyOrder<T extends { id: string }>(entries: T[], order: readonly string[]): T[] {
  const position = new Map<string, number>()
  for (const id of order) if (!position.has(id)) position.set(id, position.size)
  const ordered = entries
    .filter((entry) => position.has(entry.id))
    .sort((a, b) => position.get(a.id)! - position.get(b.id)!)
  return [...ordered, ...entries.filter((entry) => !position.has(entry.id))]
}

/**
 * Replaces the ids of one group in the stored order, keeping other groups' ids, so each
 * list of the arrangement dialog saves independently.
 */
export function replaceGroupOrder(
  order: readonly string[],
  groupIds: readonly string[],
  next: readonly string[]
): string[] {
  const group = new Set(groupIds)
  return [...order.filter((id) => !group.has(id)), ...next]
}

/** Moves one entry up (-1) or down (+1); out-of-range moves leave the list unchanged. */
export function move<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return [...list]
  const next = [...list]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

/** True when the address is the page itself or a page beneath it (the overview is exact). */
export function isActivePath(url: string, href: string) {
  const path = url.split(/[?#]/, 1)[0]
  if (href === '/') return path === '/'
  return path === href || path.startsWith(`${href}/`)
}

/** One tab of an application, as the server sends it (ApplicationTab, #217). */
export type AppTab = {
  key: string
  kind: 'page' | 'resource'
  label: string
  href: string
  icon?: string
}

/** An application the user may open: one sidebar entry, its tabs inside the page (#217). */
export type AppEntry = {
  name: string
  label: string
  href: string
  tabs: AppTab[]
  /** Shortcuts to other applications the user may open (#239). */
  links?: AppLink[]
}

/** A shortcut from one application to another (`Module.links`, #239). */
export type AppLink = { module: string; tab?: string; label: string; href: string }

/**
 * The applications as module groups (stable id `module.<name>`), so the menu order, the top
 * layout's drop-down menus and the arrangement dialog keep working with the new shape.
 */
export function appGroups(apps: AppEntry[]): ModuleGroup[] {
  return apps.map((app) => ({
    id: `module.${app.name}`,
    module: app.name,
    label: app.label,
    links: app.tabs.map((tab) => ({
      name: tab.key,
      label: tab.label,
      href: tab.href,
      module: app.name,
      moduleLabel: app.label,
      kind: tab.kind,
      ...(tab.icon ? { icon: tab.icon } : {}),
    })),
  }))
}

/**
 * The address the navigation marks: the list behind an open record dialog (its overlay keeps
 * the list's address), otherwise the page's own, so a dialog opened over a designed page keeps
 * that page's application and tab current (#217).
 */
export function navigationAddress(props: { overlay?: { list?: string } }, url: string) {
  return props.overlay?.list ?? url
}

/** The module group and link holding the address, by the longest matching link address. */
export function groupFor(
  groups: ModuleGroup[],
  url: string
): { group: ModuleGroup; link: NavigationLink } | null {
  let best: { group: ModuleGroup; link: NavigationLink } | null = null
  for (const group of groups)
    for (const link of group.links)
      if (isActivePath(url, link.href) && (!best || link.href.length > best.link.href.length))
        best = { group, link }
  return best
}

/**
 * The application and tab holding the address: the longest matching tab address wins, so a
 * record page (`/resources/suppliers/7`) keeps its list's tab and nested pages keep theirs.
 */
export function appFor(apps: AppEntry[], url: string): { app: AppEntry; tab: AppTab } | null {
  let best: { app: AppEntry; tab: AppTab } | null = null
  for (const app of apps)
    for (const tab of app.tabs)
      if (isActivePath(url, tab.href) && (!best || tab.href.length > best.tab.href.length))
        best = { app, tab }
  return best
}
