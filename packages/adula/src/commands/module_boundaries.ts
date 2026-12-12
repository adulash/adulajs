import { lstat, readFile, readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { joinTable } from '../resource/define_resource.js'
import type { Module } from '../resource/types.js'
import type { Finding } from './doctor.js'

/** Where an application declares what it offers the other applications (#236). */
export const PUBLIC_SURFACE = 'public.ts'

type ModuleShape = Pick<Module, 'name' | 'dependsOn' | 'resources'>

/** Each table a module's resources create, with its owner module. */
export function moduleTables(modules: readonly ModuleShape[]) {
  const owners = new Map<string, string>()
  for (const module of modules)
    for (const resource of module.resources) {
      owners.set(resource.name, module.name)
      for (const [key, field] of Object.entries(resource.fields))
        if (field.type === 'manyToMany')
          owners.set(
            joinTable(resource.name, key, { resource: field.resource, table: field.table }).table,
            module.name
          )
    }
  return owners
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The raw accesses one source file makes to the given tables: a query builder call that
 * names the table (`trx('orders')`, `db.from('orders as o')`, `.join('orders')`) or SQL text
 * that reads or writes it (`from orders`, `join "orders"`). Comment lines are skipped. A
 * heuristic: it finds the usual forms, and module review covers the rest.
 */
export function rawTableAccesses(source: string, tables: readonly string[]) {
  const found: { line: number; table: string }[] = []
  if (!tables.length) return found
  const names = tables.map(escape).join('|')
  const call = new RegExp(
    `(?:\\b(?:db|trx|knex|tx|client|connection|database)|\\.(?:from|table|into|join|leftJoin|rightJoin|innerJoin|leftOuterJoin|rightOuterJoin|fullOuterJoin|crossJoin|with|withRecursive))\\s*\\(\\s*['"\`](${names})(?:\\s+as\\s+\\w+)?['"\`]`,
    'g'
  )
  const sql = new RegExp(`\\b(?:from|join|into)\\s+"?(${names})"?(?=[\\s,;)"'\`]|$)`, 'gi')
  const update = new RegExp(`\\bupdate\\s+"?(${names})"?\\s+set\\b`, 'gi')
  // Prose such as "read from orders" is not SQL: from/join/into count only on a line that
  // also carries a raw call or an SQL verb.
  const sqlLine =
    /\b(?:raw|rawQuery|whereRaw|joinRaw|fromRaw|orderByRaw|havingRaw|select|insert|delete)\b/i
  source.split(/\r?\n/).forEach((text, index) => {
    const trimmed = text.trim()
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return
    const seen = new Set<string>()
    for (const pattern of sqlLine.test(text) ? [call, sql, update] : [call, update])
      for (const match of text.matchAll(pattern)) seen.add(match[1])
    for (const table of seen) found.push({ line: index + 1, table })
  })
  return found
}

/**
 * The modules whose public surface a source file imports, in alias (`#modules/x/public`) or
 * relative (`../../x/public.js`) form; `path` is the file's path under the system root.
 */
function publicImports(source: string, path: string) {
  const directory = path.slice(0, path.lastIndexOf('/'))
  return [...source.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)].flatMap((match) => {
    let target = match[1]
    if (target.startsWith('.')) {
      const parts: string[] = []
      for (const part of `${directory}/${target}`.split('/'))
        if (part === '..') parts.pop()
        else if (part !== '.' && part !== '') parts.push(part)
      target = parts.join('/')
    }
    const found = /(?:^|\/|#)modules\/([^/]+)\/public(?:\.[cm]?[jt]s)?$/.exec(target)
    return found ? [found[1]] : []
  })
}

async function sources(directory: string) {
  const files: string[] = []
  // The module's migrations create its own tables and reference others through foreign keys.
  const migrations = join(directory, 'migrations')
  const walk = async (path: string): Promise<void> => {
    const entry = await lstat(path)
    if (entry.isSymbolicLink()) return
    if (entry.isDirectory()) {
      if (path === migrations) return
      const children = await readdir(path)
      for (const child of children.sort()) await walk(join(path, child))
    } else if (/\.[cm]?[jt]sx?$/.test(path) && !/\.d\.ts$/.test(path)) files.push(path)
  }
  try {
    await walk(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return files
}

/**
 * Scans each registered application's code (`<modulesDirectory>/<name>`, migrations
 * excepted) for raw queries on another application's tables, and for imports of another
 * application's public surface that its `dependsOn` does not declare (#236). Reads go through
 * the owner's `public.ts`; the lint rule `adula/no-cross-module-import` refuses other imports.
 * A warning, so an existing system is not failed by a minor upgrade; module review blocks
 * such reads from merging.
 */
export async function diagnoseModuleBoundaries(
  root: string,
  modules: readonly ModuleShape[],
  modulesDirectory: string | ((module: string) => string) = 'app/modules'
): Promise<Finding> {
  const owners = moduleTables(modules)
  const reads: string[] = []
  const undeclared: string[] = []
  for (const module of modules) {
    const directory =
      typeof modulesDirectory === 'function'
        ? modulesDirectory(module.name)
        : join(modulesDirectory, module.name)
    const foreign = [...owners].filter(([, owner]) => owner !== module.name).map(([t]) => t)
    for (const file of await sources(join(root, directory))) {
      const source = await readFile(file, 'utf8')
      const path = relative(root, file).replaceAll('\\', '/')
      for (const { line, table } of rawTableAccesses(source, foreign))
        reads.push(`${path}:${line} queries ${table} of ${owners.get(table)}`)
      for (const target of publicImports(source, path))
        if (target !== module.name && !module.dependsOn.includes(target))
          undeclared.push(`${path} imports ${target}/public.ts without dependsOn: ['${target}']`)
    }
  }
  const messages = [
    ...(reads.length
      ? [
          `Raw queries on another application's tables; read them through the owner's ${PUBLIC_SURFACE} (ask its owner to offer the value there): ${reads.join(', ')}`,
        ]
      : []),
    ...(undeclared.length
      ? [`Imports of an application that dependsOn does not declare: ${undeclared.join(', ')}`]
      : []),
  ]
  return {
    check: 'modules.boundaries',
    status: messages.length ? 'warn' : 'pass',
    message: messages.length
      ? messages.join(' | ')
      : "No application queries another application's tables or imports an undeclared one",
  }
}

/** The names each module's public surface exports, for the capability catalog. */
export async function publicSurfaces(
  root: string,
  modules: readonly Pick<Module, 'name'>[],
  modulesDirectory = 'app/modules'
) {
  const surfaces: Record<string, string[]> = {}
  for (const module of modules) {
    let source: string
    try {
      source = await readFile(join(root, modulesDirectory, module.name, PUBLIC_SURFACE), 'utf8')
    } catch {
      continue
    }
    const names = new Set<string>()
    for (const match of source.matchAll(
      /^export\s+(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|const\s+enum|const|let|var|class|enum)\s+([A-Za-z_$][\w$]*)/gm
    ))
      names.add(match[1])
    if (/^export\s+default\b/m.test(source)) names.add('default')
    // `export type { ... }` lists only types and does not match; `type` entries are skipped.
    for (const match of source.matchAll(/^export\s*\{([^}]*)\}/gm))
      for (const part of match[1].split(','))
        if (part.trim() && !/^type\s/.test(part.trim()))
          names.add(
            part
              .trim()
              .split(/\s+as\s+/)
              .pop()!
              .trim()
          )
    surfaces[module.name] = [...names]
  }
  return surfaces
}
