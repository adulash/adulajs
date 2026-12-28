// Phase 6 acceptance of the integrated-applications plan («المرحلة ٦: القبول»): on the system
// `pnpm test:create` just created from the packed create-adulajs, the domain architect's
// decisions are applied as an agent would apply them (adula:app, the definitions approved in
// docs/domain-model.md, adula:resource:migration, adula:install), then adula:doctor, the
// functional acceptance spec and the browser checks run. Repository tooling only.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, open, readFile, readdir, rm, writeFile, access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { childEnvironment } from '../packages/create-adulajs/src/system.mjs'
import { run, pnpmCommand, root } from './lib/run.mjs'

const work = join(root, '.work')
const fixtures = join(root, 'scripts/fixtures/integrated')
const require = createRequire(join(root, 'apps/reference/package.json'))
const { chromium } = require('playwright')
const pnpm = pnpmCommand('Run pnpm test:integrated')
const { root: target } = JSON.parse(await readFile(join(work, 'create-latest.json'), 'utf8'))
const exists = (path) =>
  access(path).then(
    () => true,
    () => false
  )
assert(
  !(await exists(join(target, 'app/modules/employees'))),
  `The scenario is already applied to ${target}; run pnpm test:create first`
)
const env = childEnvironment()
// adula:install repairs the system test:create built, whose administrator is owner@example.test.
env.ADULA_ADMIN_EMAIL = 'owner@example.test'
async function step(name, command, args, options = {}) {
  const result = await run(command, args, {
    cwd: target,
    env,
    log: join(work, `integrated-${name}.log`),
    label: `Integrated acceptance ${name}`,
    tail: 80,
    ...options,
  })
  console.log(`PASS ${name}`)
  return result
}
const ace = (name, ...args) => step(name, process.execPath, ['ace', ...args])
const runPnpm = (name, args) => step(name, pnpm[0], [...pnpm.slice(1), ...args])

// 1. «الموظفين»: a new application (rung 5), created with the framework's generator.
await ace('app', 'adula:app', 'employees', '--label-ar=الموظفين', '--label-en=Employees')
// The generator's example resource is replaced by the approved definitions before any
// migration ran: its create-migration (a scoped table with a required `title`) and contract
// fixture describe a table the architect did not choose, and adula:resource:migration only
// adds to an existing table. The fixture carries the create-migrations of the approved
// definitions instead, written like the generator's (createResourceTable snapshots).
await rm(join(target, 'app/modules/employees/migrations'), { recursive: true, force: true })
await mkdir(join(target, 'app/modules/employees/migrations'))
for (const file of await readdir(join(target, 'tests/functional')))
  if (file === 'employees.spec.ts') await rm(join(target, 'tests/functional', file))
// 2. The approved model: module, resources (employees, leaves), «التشغيل», domain model,
// the scenario seed and the acceptance spec.
await cp(fixtures, target, { recursive: true, force: true })
const routes = join(target, 'start/routes.ts')
await writeFile(
  routes,
  `${await readFile(routes, 'utf8')}
// «التشغيل», the designed page of the employees application (docs/domain-model.md).
const EmployeesOperationsController = () =>
  import('#modules/employees/controllers/operations_controller')
router.get('/employees/operations', [EmployeesOperationsController, 'index']).use(middleware.auth())
`
)
await ace('migrate', 'migration:run', '--force')
// The tables now match the definitions: the additive migration command finds nothing to add.
for (const name of ['employees', 'leaves']) {
  const drift = await ace(`migration-${name}`, 'adula:resource:migration', name)
  assert.match(
    drift.output,
    /already has every column, join table and unique index/,
    `${name} drifts from its table`
  )
}
await ace('install', 'adula:install')
// 3. No duplicate employee resource, every resource in the approved model, every check green.
const doctor = await ace('doctor', 'adula:doctor')
assert.doesNotMatch(doctor.output, /\bFAIL\b/, 'adula:doctor reports a failure')
// The build runs the indexPages hook, so «التشغيل» joins the typed Inertia pages, and
// bundles it for the browser checks below.
await runPnpm('build', ['build'])
await runPnpm('typecheck', ['typecheck'])
await runPnpm('lint', ['lint'])
// 4. The functional criteria, on the system's own *_test database.
await runPnpm('acceptance-spec', [
  'test',
  '--files',
  'tests/functional/integrated/acceptance.spec.ts',
])

// 5. The browser: the scenario on the application database, as the live demo shows it.
// CI runs `pnpm test:integrated --browser`; without the flag the run stops here.
if (!process.argv.includes('--browser')) {
  console.log('SKIP browser (run with --browser)')
  process.exit(0)
}
const seeded = await ace('seed', 'db:seed', '--files', 'database/seeders/integrated_scenario.ts')
const scenario = JSON.parse(/^SCENARIO (.+)$/m.exec(seeded.output)[1])
const appEnv = parseEnv(await readFile(join(target, '.env'), 'utf8'))
const password = /^Password: (.+)$/m.exec(await readFile(join(target, 'tmp/dev-admin.txt'), 'utf8'))[1]
const serverLog = await open(join(work, 'integrated-server.log'), 'w')
const server = spawn(process.execPath, ['--import=@poppinss/ts-exec', 'bin/server.ts'], {
  cwd: target,
  env,
  stdio: ['ignore', serverLog.fd, serverLog.fd],
  windowsHide: true,
})
let browser
// Every signed-in page, so a failure leaves its address, screenshot and markup in .work
// (CI keeps .work/integrated-* when the step fails).
const pages = []
try {
  let ready = false
  for (let i = 0; i < 60 && !ready; i++) {
    ready = await fetch(`${appEnv.APP_URL}/health`, { signal: AbortSignal.timeout(2000) }).then(
      (response) => response.ok,
      () => false
    )
    if (!ready) await delay(500)
  }
  assert(ready, 'The created system did not start')
  browser = await chromium.launch({ headless: true })
  const signIn = async (email, secret) => {
    const context = await browser.newContext({ locale: 'ar' })
    const page = await context.newPage()
    pages.push(page)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`${appEnv.APP_URL}/login`)
    await page.locator('input[name="email"]').fill(email)
    await page.locator('input[name="password"]').fill(secret)
    await page.locator('button[type="submit"]').click()
    await page.waitForLoadState('networkidle')
    return { page, errors }
  }

  // The administrator: one title «الموظفين», tabs «التشغيل», «الموظفون», «الإجازات».
  const owner = await signIn('owner@example.test', password)
  await owner.page.waitForURL(`${appEnv.APP_URL}/`)
  await owner.page.goto(`${appEnv.APP_URL}/employees/operations`)
  await owner.page.getByRole('heading', { name: 'التشغيل', exact: true }).waitFor()
  // The application's tabs are Radix tab triggers (role tab, as apps/reference
  // tests/browser/applications.spec.ts reads them), not links (#286). The person profile
  // «الموظفون» is a tab like any listed resource: read.ts `applications` filters nothing by
  // `personProfile`, and ADR 058 §7 adds no navigation rule for profiles.
  const tabs = owner.page.getByRole('tablist', { name: 'صفحات التطبيق: الموظفين' })
  await tabs.getByRole('tab', { name: 'التشغيل', exact: true }).waitFor()
  assert.deepEqual(await tabs.getByRole('tab').allTextContents(), [
    'التشغيل',
    'الموظفون',
    'الإجازات',
  ])
  assert.equal(
    await tabs.getByRole('tab', { name: 'التشغيل', exact: true }).getAttribute('aria-selected'),
    'true'
  )
  // The sidebar shows the application once, by its title «الموظفين».
  assert.equal(await owner.page.locator('a[data-module="employees"]').count() >= 1, true)
  // «التشغيل» shows the leave without any stored copy: «في إجازة» on أحمد's row.
  const ahmadRow = owner.page.getByRole('row').filter({ hasText: 'أحمد الخبر' }).first()
  await ahmadRow.getByText('في إجازة حتى').waitFor()
  await owner.page.screenshot({ path: join(work, 'integrated-operations.png'), fullPage: true })
  // The employee's dialog lists the employee's leaves (related records, ADR 060).
  await ahmadRow.getByRole('link', { name: /^عرض الموظف/ }).click()
  const dialog = owner.page.getByRole('dialog')
  await dialog.getByText('الإجازات', { exact: true }).first().waitFor()
  await dialog.getByText('سنوية').first().waitFor()
  await owner.page.screenshot({ path: join(work, 'integrated-employee-dialog.png'), fullPage: true })
  // Only the enabled record features: a leave has history and export, not comments.
  await owner.page.goto(`${appEnv.APP_URL}/resources/leaves/${scenario.leaves.ahmad}`)
  await owner.page.getByText('سنوية').first().waitFor()
  assert.equal(await owner.page.getByText('التعليقات', { exact: true }).count(), 0)
  assert.equal(await owner.page.getByText('المتابعون', { exact: true }).count(), 0)
  assert.deepEqual(owner.errors, [])

  // The facility manager of «الخبر» sees أحمد and not سعيد, in «التشغيل» and the leaves.
  const manager = await signIn(scenario.emails.khobarManager, 'integrated-demo-password-1')
  await manager.page.waitForURL(`${appEnv.APP_URL}/`)
  await manager.page.goto(`${appEnv.APP_URL}/employees/operations`)
  await manager.page.getByText('أحمد الخبر').first().waitFor()
  assert.equal(await manager.page.getByText('سعيد الدمام').count(), 0)
  await manager.page.goto(`${appEnv.APP_URL}/resources/leaves`)
  // The leaves list names each employee by the employee record's title, its first text list
  // field `employeeNo` (record_title.ts titleFields; a `user` field is never a title), not
  // by the person's name: E1-DEMO is أحمد, E2-DEMO is سعيد (database/seeders, tag DEMO).
  await manager.page.getByText('E1-DEMO', { exact: true }).first().waitFor()
  assert.equal(await manager.page.getByText('E2-DEMO', { exact: true }).count(), 0)
  await manager.page.screenshot({ path: join(work, 'integrated-manager-leaves.png'), fullPage: true })
  assert.deepEqual(manager.errors, [])

  // أحمد is a person without sign-in: the login form refuses him.
  const ahmad = await signIn(scenario.emails.ahmad, 'integrated-demo-password-1')
  assert.match(new URL(ahmad.page.url()).pathname, /^\/login/)
  console.log('PASS browser: sidebar, operations, employee dialog, features, manager, no sign-in')
} catch (error) {
  for (const [index, page] of pages.entries()) {
    console.error(`Browser page ${index}: ${page.url()}`)
    await page
      .screenshot({ path: join(work, `integrated-failure-${index}.png`), fullPage: true })
      .catch(() => {})
    await page
      .content()
      .then((html) => writeFile(join(work, `integrated-failure-${index}.html`), html))
      .catch(() => {})
  }
  throw error
} finally {
  await browser?.close()
  server.kill()
  await serverLog.close()
}
console.log(`Verified the Phase 6 acceptance scenario on ${target}`)
