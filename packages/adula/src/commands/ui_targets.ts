import { lstat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

/**
 * The files `adula:ui` may write and `adula:doctor` checks through `ui.lock.json` (ADR 007,
 * #245). Registry components live in `inertia/components/ui`; the workspace shell is named
 * here file by file, never as a directory, so the command cannot reach a project-owned file
 * beside them (other layouts, pages, `inertia/components/account/*`).
 */

/** The registry item that delivers the workspace shell. `adula:ui add all` leaves it out. */
export const SHELL_ITEM = 'shell'

/** Every file of the workspace shell: the layouts and the components they import. */
export const SHELL_FILES: readonly string[] = Object.freeze([
  'inertia/components/account-menu.tsx',
  'inertia/components/account/request.ts',
  'inertia/components/admin-nav.tsx',
  'inertia/components/admin_sections.ts',
  'inertia/components/app-tabs.tsx',
  'inertia/components/appearance.ts',
  'inertia/components/assistant/assistant-launcher.tsx',
  'inertia/components/assistant/notice.tsx',
  'inertia/components/assistant/proposal-dialog.tsx',
  'inertia/components/backup-banner.tsx',
  'inertia/components/brand-mark.tsx',
  'inertia/components/flash-messages.tsx',
  'inertia/components/header_icon.ts',
  'inertia/components/invite-user-dialog.tsx',
  'inertia/components/module_icons.ts',
  'inertia/components/nav-order-dialog.tsx',
  'inertia/components/notification-bell.tsx',
  'inertia/components/occasion-banner.tsx',
  'inertia/components/page-tabs.tsx',
  'inertia/components/page_icons.ts',
  'inertia/components/preferences.ts',
  'inertia/components/rail-link.tsx',
  'inertia/components/shell_navigation.ts',
  'inertia/components/superseded_visits.ts',
  'inertia/components/tasks-button.tsx',
  'inertia/components/theme.ts',
  'inertia/components/top-navigation.tsx',
  'inertia/layouts/default.tsx',
  'inertia/layouts/workspace.tsx',
])

const COMPONENT = /^inertia\/components\/ui\/[a-z][a-z0-9_-]*\.tsx?$/

/** A registry component file (`inertia/components/ui/<name>.ts(x)`). */
export function isComponentTarget(target: string) {
  return COMPONENT.test(target)
}

/** A file of the workspace shell, named in `SHELL_FILES`. */
export function isShellTarget(target: string) {
  return SHELL_FILES.includes(target)
}

/** A file `adula:ui` may write: a registry component or a named shell file. */
export function isUiTarget(target: string) {
  return isComponentTarget(target) || isShellTarget(target)
}

const outside = (path: string) =>
  path === '..' || path.startsWith('../') || path.startsWith('..\\') || isAbsolute(path)

/**
 * Checks one registry file before `adula:ui` writes it and returns its absolute path. Only the
 * named targets pass (ADR 007, #245): registry components under inertia/components/ui and the
 * shell files of `SHELL_FILES`, never a directory. A shell file must be a verbatim
 * `registry:file` and a component must not be one. The target must not be a symbolic link and
 * its nearest existing directory must resolve inside the application, so no write leaves it.
 */
export async function assertInstallTarget(
  root: string,
  file: { target?: unknown; type?: unknown }
): Promise<string> {
  if (typeof file.target !== 'string' || !isUiTarget(file.target))
    throw new Error(
      `Registry file outside the allowed targets: ${String(file.target)}; registry files must stay in inertia/components/ui or the named shell files`
    )
  if (isShellTarget(file.target) !== (file.type === 'registry:file'))
    throw new Error(`Registry file ${file.target} has an unexpected type`)
  const path = resolve(root, file.target)
  if (outside(relative(root, path))) throw new Error('Registry files must stay in the application')
  const realRoot = await realpath(root)
  try {
    const entry = await lstat(path)
    if (entry.isSymbolicLink())
      throw new Error(`Registry target is a symbolic link: ${file.target}`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  for (let directory = dirname(path); ; directory = dirname(directory)) {
    let real: string
    try {
      real = await realpath(directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      continue
    }
    if (outside(relative(realRoot, real)))
      throw new Error(`Registry target resolves outside the application: ${file.target}`)
    return path
  }
}

/**
 * Checks one registry item before `adula:ui` installs it (#245): only the shell item may bring
 * shell files and no item may depend on it, so `add all` and `add <component>` can never
 * write a layout; every npm package is the exact version the registry pins.
 */
export function assertRegistryItem(
  name: string,
  item: {
    registryDependencies?: readonly unknown[]
    dependencies?: readonly unknown[]
    files?: readonly { target?: unknown }[]
  },
  pins: Record<string, string>
) {
  if ((item.registryDependencies ?? []).includes(SHELL_ITEM))
    throw new Error(`Registry item ${name} cannot depend on the workspace shell`)
  if (name !== SHELL_ITEM)
    for (const file of item.files ?? [])
      if (typeof file.target === 'string' && isShellTarget(file.target))
        throw new Error(`Registry item ${name} cannot write the shell file ${file.target}`)
  for (const spec of item.dependencies ?? []) {
    const match =
      typeof spec === 'string'
        ? /^(@?[a-z0-9][\w.-]*(?:\/[\w.-]+)?)@(\d+\.\d+\.\d+)$/.exec(spec)
        : null
    if (!match || pins[match[1]] !== match[2])
      throw new Error(`Registry item ${name} names an unpinned package: ${String(spec)}`)
  }
}

/**
 * shadcn writes every file under `src/` when the application has that folder, away from the
 * targets checked and recorded here, so `adula:ui` refuses to run there.
 */
export async function assertNoSourceDirectory(root: string) {
  try {
    await lstat(join(root, 'src'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  throw new Error(
    'adula:ui cannot install into an application with a src folder: shadcn would write the files under src/'
  )
}
