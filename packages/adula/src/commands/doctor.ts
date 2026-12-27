import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type { Settings } from '../services/settings.js'
import { ADULA_VERSION } from '../version.js'
import { agentAssets, managedRules, digest } from './agent_assets.js'
import { columnName, identifier, joinTable, scopeParents } from '../resource/define_resource.js'
import { decimalShape, uniqueIgnoresCase } from '../resource/values.js'
import type { Knex } from 'knex'
import type { Field, Module, OrgUnitType, Resource } from '../resource/types.js'
import { FRAMEWORK_PATHS } from '../resource/registry.js'
import type { Rule } from '../auth/ability.js'
import { describeDrift, inSync, migratable, schemaDrift } from '../database/schema_diff.js'
import type { WorkflowDefinition } from '../workflows/define_workflow.js'
import type { RuntimeHealth } from '../core/health.js'
import { staticDefault } from '../resource/dynamic.js'
import { deferredAddition, withDeferred } from './snapshot.js'
import {
  orgUnitCodeDuplicates,
  orgUnitCodeIndexScope,
  type OrgUnitCodeScope,
} from '../database/org_unit_code.js'
import { isUiTarget } from './ui_targets.js'

export type Finding = {
  check: string
  status: 'pass' | 'warn' | 'fail' | 'info'
  message: string
}

// The deployment volume and backup scripts share this application-relative path.
const UPLOADS_PATH = 'storage/uploads'
const UPLOADS_WARNING_BYTES = 5_000_000_000
/** An event the worker has not published within this age suggests that no worker runs. */
const OUTBOX_STALE_MS = 60_000

async function assertContained(root: string, path: string) {
  const resolved = relative(await realpath(root), await realpath(path))
  if (
    resolved === '..' ||
    resolved.startsWith('../') ||
    resolved.startsWith('..\\') ||
    isAbsolute(resolved)
  )
    throw new Error('Path resolves outside the application')
}

async function visitFiles(
  root: string,
  directory: string,
  visit: (path: string, bytes: number) => Promise<void> | void
): Promise<boolean> {
  const path = join(root, directory)
  try {
    await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  await assertContained(root, path)
  const walk = async (current: string): Promise<void> => {
    const entry = await lstat(current)
    if (entry.isSymbolicLink()) throw new Error('Symbolic links require manual inspection')
    if (entry.isFile()) {
      await visit(relative(root, current).replaceAll('\\', '/'), entry.size)
      return
    }
    if (!entry.isDirectory()) throw new Error('Unsupported filesystem entry')
    const children = await readdir(current)
    for (const child of children.sort()) await walk(join(current, child))
  }
  const entry = await lstat(path)
  if (!entry.isDirectory()) throw new Error('Expected a directory')
  await walk(path)
  return true
}

export function assessUploadSize(bytes: number): Finding {
  const large = bytes > UPLOADS_WARNING_BYTES
  return {
    check: 'storage.uploads',
    status: large ? 'warn' : 'pass',
    message: `${UPLOADS_PATH} contains ${bytes} bytes (${(bytes / 1_000_000_000).toFixed(2)} GB); ${
      large
        ? 'above 5 GB, plan an S3 migration and verify the uploaded files before removing local copies'
        : 'within the 5 GB local-storage warning threshold'
    }`,
  }
}

export async function diagnoseUploads(root: string): Promise<Finding> {
  try {
    let bytes = 0
    const exists = await visitFiles(root, UPLOADS_PATH, (_path, size) => {
      bytes += size
    })
    return exists
      ? assessUploadSize(bytes)
      : {
          check: 'storage.uploads',
          status: 'pass',
          message: `${UPLOADS_PATH} does not exist; no local uploads volume to measure`,
        }
  } catch {
    return {
      check: 'storage.uploads',
      status: 'warn',
      message: `Cannot completely measure ${UPLOADS_PATH}; check permissions, directory structure and symbolic links. Size is unknown`,
    }
  }
}

async function diagnosePages(root: string, changed: string[]): Promise<Finding> {
  if (!changed.length)
    return {
      check: 'ui.pages',
      status: 'pass',
      message:
        'No copied UI drift detected; page compatibility still requires typecheck and page tests',
    }
  const pages: string[] = []
  const collect = (file: string) => {
    if (/\.[jt]sx$/.test(file)) pages.push(file)
  }
  try {
    await visitFiles(root, 'inertia/pages', collect)
    // Module-local page overrides are also project-owned extension points.
    await visitFiles(root, 'app/modules', (file) => {
      if (/^app\/modules\/[^/]+\/pages\//.test(file)) collect(file)
    })
  } catch {
    return {
      check: 'ui.pages',
      status: 'warn',
      message: `UI review required (${changed.join('; ')}), but page sources could not be completely inventoried. Check source permissions and symbolic links, then run typecheck and page tests`,
    }
  }
  return {
    check: 'ui.pages',
    status: 'warn',
    message: `UI review required (${changed.join('; ')}). ${
      pages.length
        ? `Review all ${pages.length} project-owned page sources: ${pages.sort().join(', ')}`
        : 'No page sources found in inertia/pages or app/modules/*/pages; review overrides in the source checkout'
    }. This is a conservative inventory, not import dependency analysis; run typecheck and page tests`,
  }
}

export async function diagnoseUi(root: string): Promise<Finding[]> {
  try {
    const lock = JSON.parse(await readFile(join(root, 'ui.lock.json'), 'utf8'))
    if (
      typeof lock.version !== 'string' ||
      typeof lock.adulaCompatibility !== 'string' ||
      !lock.files ||
      typeof lock.files !== 'object' ||
      Array.isArray(lock.files)
    )
      throw new Error('Invalid UI lock')
    const compatible = lock.adulaCompatibility === ADULA_VERSION.split('.').slice(0, 2).join('.')
    const customized: string[] = []
    for (const [file, entry] of Object.entries(lock.files) as [string, { hash: string }][]) {
      if (
        // Registry components and the named shell files only (#245), as adula:ui writes them.
        !isUiTarget(file) ||
        !entry ||
        typeof entry.hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(entry.hash)
      )
        throw new Error('Invalid UI lock entry')
      const path = join(root, file)
      await assertContained(root, path)
      const info = await lstat(path)
      if (!info.isFile()) throw new Error('UI component must be a regular file')
      if (digest(await readFile(path, 'utf8')) !== entry.hash) customized.push(file)
    }
    const changes = [
      ...(!compatible ? ['UI registry compatibility differs from this AdulaJS version'] : []),
      ...(customized.length ? [`copied UI changed: ${customized.sort().join(', ')}`] : []),
    ]
    return [
      {
        check: 'ui.compatibility',
        status: compatible ? 'pass' : 'fail',
        message: compatible
          ? 'UI registry is compatible with this AdulaJS version'
          : 'UI registry version requires a compatibility review',
      },
      {
        check: 'ui.customizations',
        status: customized.length ? 'warn' : 'pass',
        message: customized.length
          ? `${customized.length} project-owned UI files are customized; review diffs before updates`
          : 'UI files match the installed registry snapshot',
      },
      await diagnosePages(root, changes),
    ]
  } catch {
    return [
      {
        check: 'ui.registry',
        status: 'fail',
        message: 'UI lock or component files are missing or invalid; run adula:ui add all',
      },
    ]
  }
}

export async function diagnoseAgentSkills(root: string): Promise<Finding> {
  let valid = false
  try {
    const assets = await agentAssets()
    const lock = JSON.parse(await readFile(join(root, 'adula.lock.json'), 'utf8'))
    valid = lock.version === ADULA_VERSION && lock.managedRules === digest(assets.rules)
    for (const [skillPath, content] of Object.entries(assets.skills)) {
      const actual = await readFile(join(root, skillPath), 'utf8')
      valid =
        valid && lock.skills?.[skillPath] === digest(content) && digest(actual) === digest(content)
    }
  } catch {
    valid = false
  }
  return {
    check: 'agent.skills',
    status: valid ? 'pass' : 'fail',
    message: valid
      ? 'Managed skill hashes match this AdulaJS version'
      : 'Run adula:install to synchronize managed rules and skills',
  }
}

export async function diagnose(
  root: string,
  settings: Settings,
  production: boolean,
  env: Record<string, string | undefined>,
  now = Date.now()
): Promise<Finding[]> {
  const findings: Finding[] = []
  findings.push(await diagnoseUploads(root))
  const version = await settings.get<string>('adula.version')
  findings.push({
    check: 'adula.version',
    status: version === ADULA_VERSION ? 'pass' : 'fail',
    message:
      version === ADULA_VERSION
        ? `AdulaJS ${ADULA_VERSION} is installed`
        : 'Run adula:install after migrations; installed AdulaJS version differs',
  })
  const template = await readFile(
    new URL('../../agent/AGENTS.template.md', import.meta.url),
    'utf8'
  )
  let agents = ''
  try {
    agents = await readFile(join(root, 'AGENTS.md'), 'utf8')
  } catch {}
  const managed = managedRules
  findings.push({
    check: 'agent.rules',
    status: managed(agents) === managed(template) ? 'pass' : 'fail',
    message:
      managed(agents) === managed(template)
        ? 'Managed rules match'
        : 'Managed AGENTS.md was changed or is missing',
  })
  const keys = [
    'BACKUP_S3_ENDPOINT',
    'BACKUP_S3_BUCKET',
    'BACKUP_S3_REGION',
    'BACKUP_S3_ACCESS_KEY_ID',
    'BACKUP_S3_SECRET_ACCESS_KEY',
  ]
  const configured = keys.every((key) => Boolean(env[key]))
  findings.push({
    check: 'backup.config',
    status: configured ? 'pass' : production ? 'fail' : 'warn',
    message: configured ? 'Offsite settings are present' : 'Offsite backup is not configured',
  })
  for (const [key, maxDays] of [
    ['backup.lastOffsite', 2],
    ['backup.lastRestoreTest', 90],
  ] as const) {
    const date = await settings.get<string>(key)
    const fresh =
      date &&
      Number.isFinite(Date.parse(date)) &&
      now - Date.parse(date) >= 0 &&
      now - Date.parse(date) < maxDays * 86400000
    findings.push({
      check: key,
      status: fresh ? 'pass' : production ? 'fail' : 'warn',
      message: fresh ? `${key} is current` : `${key} is missing or older than ${maxDays} days`,
    })
  }
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  findings.push({
    check: 'boundaries',
    status:
      pkg.dependencies?.['patch-package'] ||
      pkg.devDependencies?.['patch-package'] ||
      pkg.pnpm?.patchedDependencies
        ? 'fail'
        : 'pass',
    message: 'Application may not patch AdulaJS internals',
  })
  findings.push(await diagnoseAgentSkills(root))
  if (pkg.dependencies?.['@adula/ui'] || pkg.devDependencies?.['@adula/ui'])
    findings.push(...(await diagnoseUi(root)))
  return findings
}

type TableShape = Pick<
  Resource,
  'name' | 'scoped' | 'version' | 'submittable' | 'unique' | 'orgUnitProfile' | 'personProfile'
> & {
  fields: Record<
    string,
    Pick<
      Field,
      'column' | 'required' | 'sequence' | 'unique' | 'searchable' | 'default' | 'visibleWhen'
    > & {
      type: string
      resource?: string
      table?: string
      precision?: number
      scale?: number
    }
  >
}

/** The columns and indexes createResourceTable derives from a definition, one entry each. */
function tableShape(resource: TableShape) {
  const shape = new Map<string, string>()
  for (const flag of ['scoped', 'version', 'submittable'] as const)
    if (resource[flag]) shape.set(flag, flag)
  if (resource.orgUnitProfile) shape.set('unique orgUnitId', 'unique (orgUnitId) as a unit profile')
  if (resource.personProfile) shape.set('unique person', 'unique (person) as a person profile')
  for (const [key, field] of Object.entries(resource.fields)) {
    if (field.type === 'hasMany') continue
    const column =
      field.type === 'manyToMany'
        ? joinTable(resource.name, key, { resource: String(field.resource), table: field.table })
            .table
        : (field.column ?? columnName(key))
    const traits = [
      field.type === 'belongsTo' || field.type === 'manyToMany'
        ? `${field.type} ${field.resource}`
        : field.type === 'decimal' || field.type === 'percent'
          ? `${field.type}(${Object.values(decimalShape(field)).join(',')})`
          : field.type,
      // The same NOT NULL rule as createResourceTable: visibleWhen may hide (and clear) it.
      ...(field.sequence || (field.required && field.visibleWhen === undefined)
        ? ['required']
        : []),
      ...(field.unique ? [uniqueIgnoresCase(field) ? 'unique ignoreCase' : 'unique'] : []),
      ...(field.searchable ? ['searchable'] : []),
      ...(staticDefault(field) !== undefined && !Array.isArray(staticDefault(field))
        ? [`default ${JSON.stringify(staticDefault(field))}`]
        : []),
    ]
    shape.set(column, `${column} (${traits.join(', ')})`)
  }
  for (const keys of resource.unique ?? [])
    shape.set(`unique ${keys.join(',')}`, `unique (${keys.join(', ')})`)
  return shape
}

/**
 * A generated create-migration embeds the definition as it was at scaffold time. While it is
 * still pending, compare that snapshot with the current resource so the table matches (#20).
 */
export function diagnoseResourceSnapshots(
  pending: { file: string; source: string }[],
  resource: (name: string) => TableShape | undefined
): Finding {
  const drift: string[] = []
  // Relations the snapshot command deferred to a later migration (#99) are part of the table.
  const deferred = pending.flatMap(({ source }) => deferredAddition(source) ?? [])
  for (const { file, source } of pending) {
    const embedded = /createResourceTable\([^,]+,\s*(\{[\s\S]*\})\s*\)\s*\}/.exec(source)?.[1]
    if (!embedded) continue
    let snapshot: TableShape
    try {
      snapshot = withDeferred(JSON.parse(embedded), deferred) as TableShape
    } catch {
      continue
    }
    const current = resource(snapshot.name)
    if (!current) continue
    const [before, after] = [tableShape(snapshot), tableShape(current)]
    const changed = [...new Set([...before.keys(), ...after.keys()])]
      .filter((key) => before.get(key) !== after.get(key))
      .map((key) => after.get(key) ?? `without ${before.get(key)}`)
    if (changed.length) drift.push(`${file} (${snapshot.name}): ${changed.join('; ')}`)
  }
  return {
    check: 'resources.snapshots',
    status: drift.length ? 'warn' : 'pass',
    message: drift.length
      ? `Pending create-migrations differ from their resource definitions; run node ace adula:resource:snapshot <name> (or update the embedded definition) before migration:run; it moves a relation to a table created by a later migration into a migration that runs after that table is created: ${drift.join(' | ')}`
      : 'Pending resource migrations match their definitions',
  }
}

/**
 * Workflow recipients address roles by their stable key, or for compatibility by
 * their editable display name. List references that match no role, and those that
 * only match a display name, which a rename in the roles screen would break (#25).
 */
export function diagnoseWorkflowRoles(
  workflows: readonly Pick<WorkflowDefinition, 'name' | 'version' | 'steps'>[],
  roles: readonly (string | { key: string | null; name: string })[]
): Finding {
  const keys = new Set(
    roles.flatMap((role) => (typeof role === 'string' || !role.key ? [] : [role.key]))
  )
  const names = new Set(roles.map((role) => (typeof role === 'string' ? role : role.name)))
  const missing: string[] = []
  const byName: string[] = []
  for (const workflow of workflows)
    for (const [key, step] of Object.entries(workflow.steps)) {
      const to = step.type === 'approval' ? step.assignees : step.type === 'notify' ? step.to : null
      if (!to || typeof to !== 'object' || !('role' in to) || keys.has(to.role)) continue
      const reference = `${workflow.name}@${workflow.version}.${key} → "${to.role}"`
      if (names.has(to.role)) byName.push(reference)
      else missing.push(reference)
    }
  // Plain name lists (older hosts) cannot tell keys from names; only missing roles matter.
  const keyed = roles.some((role) => typeof role !== 'string')
  const messages = [
    ...(missing.length
      ? [
          `Workflow steps address roles that match no role key or name; approvals there fail: ${missing.join(', ')}`,
        ]
      : []),
    ...(keyed && byName.length
      ? [
          `Workflow steps address roles by display name; give each role a key and address it by key so renaming cannot detach approvers: ${byName.join(', ')}`,
        ]
      : []),
  ]
  return {
    check: 'workflows.roles',
    status: messages.length ? 'warn' : 'pass',
    message: messages.length
      ? messages.join(' | ')
      : 'Every role addressed by a workflow step exists',
  }
}

/**
 * A child declared with `scope: { from, or }` takes its unit from a parent, so creating or
 * updating it needs `view` on every parent it may take it from (ADR 029). List roles that
 * may write such a child but have no rule that lets them view one of those parents: the
 * creates and updates that parent decides refuse them (#140, #132).
 */
export function diagnoseScopeParentRoles(
  resources: readonly Pick<Resource, 'name' | 'fields' | 'scope'>[],
  roles: readonly {
    name: string
    rules: readonly Pick<Rule, 'subject' | 'action' | 'inverted'>[]
  }[]
): Finding {
  const grants = (
    rules: readonly Pick<Rule, 'subject' | 'action' | 'inverted'>[],
    subject: string,
    wanted: readonly string[]
  ) =>
    rules.some((rule) => {
      const actions = Array.isArray(rule.action) ? rule.action : [rule.action]
      return (
        !rule.inverted &&
        (rule.subject === subject || rule.subject === 'all') &&
        actions.some((action) => action === 'manage' || wanted.includes(action))
      )
    })
  const problems: string[] = []
  for (const child of resources)
    for (const key of scopeParents(child)) {
      const field = child.fields[key]
      if (field?.type !== 'belongsTo') continue
      const declared = key === child.scope!.from ? 'scope.from' : 'scope.or'
      for (const role of roles)
        if (
          grants(role.rules, child.name, ['create', 'update']) &&
          !grants(role.rules, field.resource, ['view'])
        )
          problems.push(
            `role "${role.name}": create/update on ${child.name} needs view on ${field.resource} (${declared} ${key})`
          )
    }
  return {
    check: 'roles.scope_parents',
    status: problems.length ? 'warn' : 'pass',
    message: problems.length
      ? `Roles may write scope-inheriting records without viewing their parent; those creates and updates are refused: ${problems.join(', ')}`
      : 'Every role that writes a scope-inheriting record may view its parent',
  }
}

/** Events wait in the outbox until a worker publishes them; a stale backlog means none runs (#50). */
export function diagnoseOutbox(
  health: Pick<RuntimeHealth, 'outbox'> & {
    heartbeats: Pick<RuntimeHealth['heartbeats'], 'worker'>
  }
): Finding {
  const { backlog, oldestAgeMs } = health.outbox
  const worker = health.heartbeats.worker.healthy ? 'running' : 'not running (no recent heartbeat)'
  const stale = backlog > 0 && oldestAgeMs !== null && oldestAgeMs >= OUTBOX_STALE_MS
  return {
    check: 'events.outbox',
    status: stale ? 'warn' : 'pass',
    message: stale
      ? `${backlog} unpublished events, the oldest ${Math.round(oldestAgeMs / 1000)} s old; the worker is ${worker}. Listeners run only while \`node ace adula:worker\` runs`
      : `No outbox event is older than ${OUTBOX_STALE_MS / 1000} s; the worker is ${worker}`,
  }
}

/**
 * Compares every registered resource with its live table (see schemaDrift): missing
 * columns, different types, NOT NULL columns the definition lets be empty, missing unique
 * indexes, unique indexes still counting cancelled documents and missing join tables. Run
 * `node ace adula:resource:migration <name>` to add what is missing and apply the
 * relaxing changes.
 */
export async function diagnoseResourceSchemas(
  db: Knex,
  resources: readonly Resource[]
): Promise<Finding> {
  const problems: string[] = []
  const missing = new Set<string>()
  for (const resource of resources) {
    const drift = await schemaDrift(db, resource)
    if (inSync(drift)) continue
    if (migratable(drift)) missing.add(resource.name)
    problems.push(...describeDrift(drift))
  }
  return {
    check: 'resources.schema',
    status: problems.length ? 'warn' : 'pass',
    message: problems.length
      ? `The database differs from the resource definitions: ${problems.join('; ')}${
          missing.size
            ? `. Add what is missing with ${[...missing].map((name) => `node ace adula:resource:migration ${name}`).join(', ')}, then migration:run`
            : ''
        }`
      : 'Every resource table matches its definition',
  }
}

/** One registered route as the router lists it: its pattern and methods. */
export type RegisteredRoute = { pattern: string; methods: readonly string[] }

/** Whether a route pattern (`/a/:id`, `/a/*`) serves a plain address. */
function routeServes(pattern: string, address: string) {
  const want = pattern.split('/').filter(Boolean)
  const have = address.split('/').filter(Boolean)
  for (const [index, segment] of want.entries()) {
    // A wildcard needs at least one more segment, as the router matches it.
    if (segment === '*') return index < have.length
    if (index >= have.length) return segment.startsWith(':') && segment.endsWith('?')
    if (!segment.startsWith(':') && segment !== have[index]) return false
  }
  return want.length === have.length
}

/**
 * Application pages against the routes the system serves (#235): every title shown is active,
 * so a declared page needs a GET route; a GET route under `/<module>` belongs to a declared
 * page (its address or one beneath it) or the menu never reaches it; and a `nav: false`
 * resource needs a page that shows it, or nothing in the menu leads to its records.
 */
export function diagnoseModulePages(
  modules: readonly Pick<Module, 'name' | 'pages' | 'resources'>[],
  routes: readonly RegisteredRoute[]
): Finding[] {
  const pages = routes.filter((route) =>
    route.methods.some((method) => method.toUpperCase() === 'GET')
  )
  const missing: string[] = []
  const parameterOnly: string[] = []
  const undeclared: string[] = []
  const unlisted: string[] = []
  for (const module of modules) {
    const declared = (module.pages ?? []).map((page) => page.route)
    for (const page of module.pages ?? []) {
      const serving = pages.filter((route) => routeServes(route.pattern, page.route))
      if (!serving.length) missing.push(`${module.name}.${page.key} → ${page.route}`)
      // A route with parameters (`/suppliers/:id`) may serve the address by accident: the
      // page's own literal route is expected; its constraints cannot be read here.
      else if (!serving.some((route) => !/[:*]/.test(route.pattern)))
        parameterOnly.push(`${module.name}.${page.key} → ${page.route}`)
    }
    // A module named like a framework address shares its routes; it cannot have pages
    // (the registry refuses them), so its routes are the framework's.
    if (!declared.length && FRAMEWORK_PATHS.includes(module.name)) continue
    const base = `/${module.name}`
    for (const route of pages) {
      const pattern = route.pattern.replace(/\/+$/, '') || '/'
      if (pattern !== base && !pattern.startsWith(`${base}/`)) continue
      if (declared.some((page) => pattern === page || pattern.startsWith(`${page}/`))) continue
      // A module that declares pages has opted in: an undeclared route is a hidden page. One
      // that declares none (a system from before pages existed) is only advised.
      ;(declared.length ? undeclared : unlisted).push(`${module.name}: ${route.pattern}`)
    }
  }
  const shown = new Set(
    modules.flatMap((module) => (module.pages ?? []).map((page) => page.resource))
  )
  const hidden = modules.flatMap((module) =>
    module.resources
      // A unit profile is shown on its unit's page (ADR 057 §2) and a person profile on the
      // person's page (ADR 058 §7), not through a module page.
      .filter(
        (resource) =>
          resource.nav === false &&
          !shown.has(resource.name) &&
          resource.orgUnitProfile === undefined &&
          resource.personProfile !== true
      )
      .map((resource) => `${module.name}.${resource.name}`)
  )
  const failures = [
    ...(missing.length
      ? [
          `Declared pages have no GET route, so their tabs would open nothing: ${missing.join(', ')}`,
        ]
      : []),
    ...(undeclared.length
      ? [
          `GET routes under an application are not declared in its pages, so no tab reaches them: ${undeclared.join(', ')}`,
        ]
      : []),
  ]
  const warnings = [
    ...(parameterOnly.length
      ? [
          `Declared pages are served only by a route with parameters; give each its own route: ${parameterOnly.join(', ')}`,
        ]
      : []),
    ...(unlisted.length
      ? [
          `GET routes under an application that declares no pages; declare each page in the module's pages so its tab shows: ${unlisted.join(', ')}`,
        ]
      : []),
  ]
  return [
    {
      check: 'navigation.pages',
      status: failures.length ? 'fail' : warnings.length ? 'warn' : 'pass',
      message:
        failures.length || warnings.length
          ? [...failures, ...warnings].join(' | ')
          : 'Every declared page has a route and every application route is a declared page',
    },
    {
      check: 'navigation.hidden',
      status: hidden.length ? 'warn' : 'pass',
      message: hidden.length
        ? `Resources with nav: false that no page shows; the menu leads to none of their records: ${hidden.join(', ')}`
        : 'Every resource left out of the menu is shown by a page',
    },
  ]
}

/**
 * Whether the project's `users` table can hold a person without sign-in (ADR 058 §8): the
 * `sign_in_enabled` column exists and `email` and `password` accept no value. Until the
 * starter migration `users_sign_in` is copied and run, every user keeps sign-in and
 * persons without it cannot be added.
 */
export async function diagnosePersonSchema(db: Knex): Promise<Finding> {
  const columns: { column_name: string; is_nullable: string }[] = await db(
    'information_schema.columns'
  )
    .where('table_name', 'users')
    .whereIn('column_name', ['sign_in_enabled', 'email', 'password'])
    .whereRaw('table_schema = current_schema()')
    .select('column_name', 'is_nullable')
  const nullable = (name: string) =>
    columns.find((column) => column.column_name === name)?.is_nullable === 'YES'
  const missing = !columns.some((column) => column.column_name === 'sign_in_enabled')
  const required = ['email', 'password'].filter((name) => !nullable(name))
  if (!missing && !required.length)
    return {
      check: 'users.person',
      status: 'pass',
      message: 'The users table holds persons with or without sign-in',
    }
  return {
    check: 'users.person',
    status: 'warn',
    message: `${missing ? 'users.sign_in_enabled is missing' : `users ${required.join(' and ')} still required`}: every user keeps sign-in and persons without it cannot be added. Copy the starter migration database/migrations/1790000004000_users_sign_in.ts from a new system, then run node ace migration:run`,
  }
}

/**
 * The organization tree against the declared unit types (ADR 057 §1): `org.types` fails
 * when a unit has a type no module declares, and `org.type_parents` when a unit sits under
 * a parent its type does not allow. Without declared types both pass with a note, and the
 * type stays free text. The remedy is `OrgUnitsAdmin.retype` (or a move); nothing is
 * rewritten automatically.
 */
export async function diagnoseOrgUnitTypes(
  db: Knex,
  types: readonly OrgUnitType[] | undefined
): Promise<Finding[]> {
  if (!types)
    return [
      {
        check: 'org.types',
        status: 'pass',
        message: 'No module declares orgUnitTypes; unit types are free text',
      },
      { check: 'org.type_parents', status: 'pass', message: 'No declared unit types to check' },
    ]
  const units: { id: number; name: string; type: string; parent_type: string | null }[] = await db(
    'org_units as o'
  )
    .leftJoin('org_units as p', 'p.id', 'o.parent_id')
    .orderBy('o.path')
    .select('o.id', 'o.name', 'o.type', 'p.type as parent_type')
  const declared = new Map(types.map((type) => [type.key, type]))
  const named = (unit: (typeof units)[number]) => `${unit.name} (#${unit.id}, ${unit.type})`
  const undeclared = units.filter((unit) => !declared.has(unit.type))
  const misplaced = units.filter((unit) => {
    const parents = declared.get(unit.type)?.parents
    return parents !== undefined && !parents.includes(unit.parent_type ?? null)
  })
  return [
    {
      check: 'org.types',
      status: undeclared.length ? 'fail' : 'pass',
      message: undeclared.length
        ? `Units with an undeclared type: ${undeclared.slice(0, 20).map(named).join(', ')}${undeclared.length > 20 ? ` and ${undeclared.length - 20} more` : ''}. Change each to a declared type with OrgUnitsAdmin.retype (the structure screen's «تغيير النوع»)`
        : 'Every unit has a declared type',
    },
    {
      check: 'org.type_parents',
      status: misplaced.length ? 'fail' : 'pass',
      message: misplaced.length
        ? `Units under a parent their type does not allow: ${misplaced
            .slice(0, 20)
            .map((unit) => `${named(unit)} under ${unit.parent_type ?? 'the root'}`)
            .join(', ')}. Move them or change their type`
        : 'Every unit sits under a parent its type allows',
    },
  ]
}

/**
 * `org.code_scope` (ADR 057 §3): the unit code index must enforce the declared scope
 * (`orgUnitCode.unique`, `'system'` by default) and no two units may share a code in it.
 */
export async function diagnoseOrgUnitCode(db: Knex, scope: OrgUnitCodeScope): Promise<Finding> {
  const live = await orgUnitCodeIndexScope(db)
  if (live === 'missing' && !(await db.schema.hasColumn('org_units', 'code'))) {
    return {
      check: 'org.code_scope',
      status: 'fail',
      message: 'Unit codes: org_units has no code column yet; run node ace migration:run',
    }
  }
  const duplicates = await orgUnitCodeDuplicates(db, scope)
  const problems = [
    ...(live === scope
      ? []
      : [
          `the code index is ${live}, orgUnitCode.unique is '${scope}': run node ace adula:resource:migration org_units, then migration:run`,
        ]),
    ...(duplicates.length
      ? [`units share the codes ${duplicates.join(', ')} in that scope; change them first`]
      : []),
  ]
  return {
    check: 'org.code_scope',
    status: problems.length ? 'fail' : 'pass',
    message: problems.length
      ? `Unit codes: ${problems.join('; ')}`
      : `Unit codes are unique per ${scope}`,
  }
}

/**
 * `org.structure_roles` (ADR 057 §5): a role assigned at a unit acts two levels below it,
 * so a role carrying a `core.org_units` action at units without children (for `create`) or
 * without grandchildren (for the other actions) can never use it. Warns naming each role;
 * a deployment-wide assignment always applies, and an unassigned role is not judged.
 */
export async function diagnoseOrgStructureRoles(db: Knex): Promise<Finding> {
  const rules: { role_id: number; name: string; action: string }[] = await db('role_rules as rr')
    .join('roles as r', 'r.id', 'rr.role_id')
    .where('rr.subject', 'core.org_units')
    .where('rr.inverted', false)
    .whereRaw(
      "(rr.conditions IS NULL OR rr.conditions = 'null'::jsonb OR rr.conditions = '{}'::jsonb)"
    )
    .whereRaw("(rr.fields IS NULL OR rr.fields = 'null'::jsonb OR rr.fields = '[]'::jsonb)")
    .orderBy('r.name')
    .select('rr.role_id', 'r.name', 'rr.action')
  if (!rules.length)
    return {
      check: 'org.structure_roles',
      status: 'pass',
      message:
        'No role carries a structural action; only the system administrator changes the structure',
    }
  const roles = new Map<number, { name: string; create: boolean; other: boolean }>()
  for (const rule of rules) {
    const role = roles.get(rule.role_id) ?? { name: rule.name, create: false, other: false }
    if (rule.action === 'create' || rule.action === 'manage') role.create = true
    if (rule.action !== 'create') role.other = true
    roles.set(rule.role_id, role)
  }
  const assignments: { role_id: number; org_unit_id: number | null; depth: number | null }[] =
    await db('user_roles as ur')
      .leftJoin('org_units as o', 'o.id', 'ur.org_unit_id')
      .whereIn('ur.role_id', [...roles.keys()])
      .distinct('ur.role_id', 'ur.org_unit_id')
      // The deepest level below the assignment unit: 1 for a child, 2 for a grandchild.
      .select(
        db.raw(
          '(SELECT max(nlevel(d.path)) - nlevel(o.path) FROM org_units d WHERE d.path <@ o.path) AS depth'
        )
      )
  const idle: string[] = []
  for (const [roleId, role] of roles) {
    const own = assignments.filter((row) => row.role_id === roleId)
    if (!own.length) continue
    const applies = own.some(
      (row) =>
        row.org_unit_id === null ||
        (role.create && Number(row.depth ?? 0) >= 1) ||
        (role.other && Number(row.depth ?? 0) >= 2)
    )
    if (!applies) idle.push(role.name)
  }
  return {
    check: 'org.structure_roles',
    status: idle.length ? 'warn' : 'pass',
    message: idle.length
      ? `Roles whose structural actions can never apply where they are assigned: ${idle.join(', ')}. A role acts two levels below its unit (ADR 057 §5); assign it at the grandparent level or higher`
      : 'Every role carrying a structural action is assigned where it can act',
  }
}

/**
 * `org.profiles` (ADR 057 §2): a live unit profile must belong to a unit of one of its
 * `types`, and no unit may hold two live profiles of one resource (possible only while the
 * unique index is missing; `adula:resource:migration <resource>` adds it once they are
 * resolved). Tables not created yet are left to `resources.schema`.
 */
export async function diagnoseOrgUnitProfiles(
  db: Knex,
  profiles: readonly Resource[]
): Promise<Finding> {
  if (!profiles.length)
    return { check: 'org.profiles', status: 'pass', message: 'No unit profile resources' }
  const problems: string[] = []
  for (const resource of profiles) {
    const table = identifier(resource.name)
    if (!(await db.schema.hasTable(table))) continue
    const types = resource.orgUnitProfile?.types
    if (types) {
      const wrong: { id: number; unit: string; type: string }[] = await db(`${table} as p`)
        .join('org_units as o', 'o.id', 'p.org_unit_id')
        .whereNull('p.deleted_at')
        // A cancelled document no longer counts, as in the unique index.
        .where((query) => {
          if (resource.submittable) query.whereNot('p.doc_status', 2)
        })
        .whereNotIn('o.type', [...types])
        .orderBy('p.id')
        .limit(20)
        .select('p.id', 'o.name as unit', 'o.type')
      if (wrong.length)
        problems.push(
          `${resource.name} profiles of units outside its types (${types.join(', ')}): ${wrong
            .map((row) => `#${row.id} for ${row.unit} (${row.type})`)
            .join(', ')}`
        )
    }
    const shared: { org_unit_id: number; count: string }[] = await db(table)
      .whereNull('deleted_at')
      .where((query) => {
        if (resource.submittable) query.whereNot('doc_status', 2)
      })
      .groupBy('org_unit_id')
      .havingRaw('count(*) > 1')
      .orderBy('org_unit_id')
      .limit(20)
      .select('org_unit_id', db.raw('count(*) AS count'))
    if (shared.length)
      problems.push(
        `${resource.name} has more than one live profile for the units ${shared
          .map((row) => `#${row.org_unit_id}`)
          .join(', ')}; keep one each, then run node ace adula:resource:migration ${resource.name}`
      )
  }
  return {
    check: 'org.profiles',
    status: problems.length ? 'fail' : 'pass',
    message: problems.length
      ? `Unit profiles: ${problems.join('; ')}`
      : `Each unit has at most one live profile of ${profiles.map((resource) => resource.name).join(', ')}, of an allowed type`,
  }
}
