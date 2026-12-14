import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const reference = fileURLToPath(new URL('../../../apps/reference/', import.meta.url))

// The shell's inertia/components/superseded_visits.ts registers its response interceptor on the
// @inertiajs/core the application imports. It reaches the router only when @inertiajs/react
// uses that same copy; with another version installed beside it the interceptor never runs and
// a late deferred response can again bring back a record the user left with «رجوع» (#264).
test('the reference and a new system pin the @inertiajs/core their @inertiajs/react runs on', async () => {
  const reactPkg = JSON.parse(
    await readFile(join(reference, 'node_modules/@inertiajs/react/package.json'), 'utf8')
  )
  const pkg = JSON.parse(await readFile(join(reference, 'package.json'), 'utf8'))
  assert.equal(reactPkg.version, pkg.dependencies['@inertiajs/react'])
  assert.equal(pkg.dependencies['@inertiajs/core'], reactPkg.dependencies['@inertiajs/core'])
  // The creator's template carries the same pins into every new system.
  const template = JSON.parse(
    await readFile(new URL('../build/template.json', import.meta.url), 'utf8')
  )
  const created = JSON.parse(template.files['package.json'])
  assert.equal(created.dependencies['@inertiajs/react'], reactPkg.version)
  assert.equal(created.dependencies['@inertiajs/core'], reactPkg.dependencies['@inertiajs/core'])
})
