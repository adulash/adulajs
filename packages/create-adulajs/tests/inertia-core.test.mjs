import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const reference = fileURLToPath(new URL('../../../apps/reference/', import.meta.url))

// inertia/superseded_visits.ts registers its response interceptor on the @inertiajs/core the
// application imports. It reaches the router only when @inertiajs/react uses that same copy;
// with another version installed beside it the interceptor never runs and a late deferred
// response can again bring back a record the user left with «رجوع».
test('the application imports the @inertiajs/core its @inertiajs/react router runs on', async () => {
  const pkg = JSON.parse(await readFile(join(reference, 'package.json'), 'utf8'))
  const reactPkg = JSON.parse(
    await readFile(join(reference, 'node_modules/@inertiajs/react/package.json'), 'utf8')
  )
  assert.equal(reactPkg.version, pkg.dependencies['@inertiajs/react'])
  assert.equal(pkg.dependencies['@inertiajs/core'], reactPkg.dependencies['@inertiajs/core'])
})
