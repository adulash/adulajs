import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(new URL('../', import.meta.url))
const reference = join(here, '../../apps/reference')
const loaded = await import(
  pathToFileURL(createRequire(join(reference, 'package.json')).resolve('prettier')).href
)
const prettier = loaded.default ?? loaded

// Lucid regenerates database/schema.ts on every migration:run with lines longer than the
// starter's prettier width. The system's lint (eslint-plugin-prettier honours
// .prettierignore) must keep passing after a migration adds a table.
test('the starter leaves the generated database/schema.ts out of formatting', async () => {
  const { files } = JSON.parse(await readFile(join(here, 'build/template.json'), 'utf8'))
  const ignore = files['.prettierignore']
  assert.match(ignore, /^database\/schema\.ts$/m)
  const root = await mkdtemp(join(tmpdir(), 'adula-schema-'))
  try {
    await writeFile(join(root, '.prettierignore'), ignore)
    await mkdir(join(root, 'database'))
    await mkdir(join(root, 'app'))
    const unformatted = `export const columns = [${Array.from({ length: 40 }, (_, i) => `'column_${i}'`).join(', ')}]\n`
    await writeFile(join(root, 'database/schema.ts'), unformatted)
    await writeFile(join(root, 'app/source.ts'), unformatted)
    const info = (file) =>
      prettier.getFileInfo(join(root, file), { ignorePath: join(root, '.prettierignore') })
    assert.equal((await info('database/schema.ts')).ignored, true)
    // Authored sources stay formatted and checked.
    assert.equal((await info('app/source.ts')).ignored, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
