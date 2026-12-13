import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderProject } from '../src/project.mjs'

const reference = new URL('../../../apps/reference/', import.meta.url)
const source = (path) => readFile(new URL(path, reference), 'utf8')

// The shells read the company from the system's inertia/brand.ts, which the creator writes, so
// they reach a new system byte for byte as the registry delivers them and adula:ui can upgrade
// them (#245). A shell that lost that import would show the reference company (#153-#155).
test('the company identity reaches every brand spot of the workspace and guest shells', async () => {
  const target = await mkdtemp(join(tmpdir(), 'adula-brand-'))
  try {
    const files = {
      'package.json': JSON.stringify({ name: 'reference', dependencies: {} }),
      'inertia/layouts/default.tsx': await source('inertia/layouts/default.tsx'),
      'inertia/layouts/workspace.tsx': await source('inertia/layouts/workspace.tsx'),
      'inertia/components/brand-mark.tsx': await source('inertia/components/brand-mark.tsx'),
      'inertia/pages/home.tsx': await source('inertia/pages/home.tsx'),
      'inertia/app.tsx': await source('inertia/app.tsx'),
      'resources/views/inertia_layout.edge': await source('resources/views/inertia_layout.edge'),
    }
    await renderProject(
      target,
      { version: '0.0.0', files },
      { name: 'acme', identity: { company: 'شركة أكمي', logoPath: '/logo.png' } }
    )
    // The tab title before a page sets its own names the company, never the framework.
    const layout = await readFile(join(target, 'resources/views/inertia_layout.edge'), 'utf8')
    assert.match(layout, /<title data-inertia>\s*شركة أكمي\s*<\/title>/)
    assert.doesNotMatch(layout, /أدولا|AdulaJS/)
    // The creator's identity enters each file under an imported name. The shells declare names
    // of their own (the saved appearance is a local `brand`), so an imported name the file
    // also declares would be shadowed and the created system would not typecheck.
    const imported = (path, contents) => {
      const found = contents.match(/^import \{ brand(?: as (\w+))? \} from '\.{1,2}\/brand'\n/)
      assert.ok(found, `${path} imports the company identity first`)
      const local = found[1] ?? 'brand'
      // A declaration, a destructuring or a parameter of that name anywhere in the template
      // besides the import itself; a use (`name.field`) is not one.
      const declared = new RegExp(
        String.raw`\b(?:const|let|var|function|class)\s+${local}\b|\{[^}]*\b${local}\b(?!\.)[^}]*\}\s*=|\(\s*${local}\b(?!\.)`
      )
      const body = files[path].slice(found[0].length)
      assert.doesNotMatch(body, declared, `${path} declares ${local} itself`)
      return local
    }
    const read = (path) => readFile(join(target, path), 'utf8')
    // The identity itself: the company name and the logo of the mark.
    assert.equal(
      await read('inertia/brand.ts'),
      `export const brand = ${JSON.stringify({ company: 'شركة أكمي', logo: '/logo.png' }, null, 2)}\n`
    )
    // The shells are the template's, unchanged, and name no company of their own.
    for (const path of [
      'inertia/layouts/workspace.tsx',
      'inertia/layouts/default.tsx',
      'inertia/components/brand-mark.tsx',
    ])
      assert.equal(await read(path), files[path], `${path} is delivered unchanged`)
    const workspace = await read('inertia/layouts/workspace.tsx')
    assert.doesNotMatch(workspace, /أدولا/)
    // The mark lives in brand-mark.tsx (checked below); the workspace keeps no letter of its own.
    assert.doesNotMatch(workspace, /^\s*أ$/m)
    // The brand lives in the full-width header that every layout and size shares (owner
    // decision 20); it shows the company name unless a saved appearance identity wins.
    const company = imported('inertia/layouts/workspace.tsx', workspace)
    assert.ok(workspace.includes(`{savedCompany ?? ${company}.company}`))
    // The guest shell (home and account pages) shows the company too, never the reference brand.
    const guest = await read('inertia/layouts/default.tsx')
    assert.doesNotMatch(guest, /AdulaJS|أدولا/)
    const guestCompany = imported('inertia/layouts/default.tsx', guest)
    assert.ok(guest.includes(`{brand?.company ?? ${guestCompany}.company}`))
    // Home takes its title suffix from app.tsx, so it needs no brand import of its own.
    const home = await read('inertia/pages/home.tsx')
    assert.doesNotMatch(home, /AdulaJS|from '(?:~|\.\.)\/brand'/)
    const app = await read('inertia/app.tsx')
    const appCompany = imported('inertia/app.tsx', app)
    assert.ok(app.includes(`const appName = ${appCompany}.company`))
    const mark = await read('inertia/components/brand-mark.tsx')
    assert.doesNotMatch(mark, /^\s*أ$/m)
    const markCompany = imported('inertia/components/brand-mark.tsx', mark)
    assert.match(mark, new RegExp(String.raw`\{${markCompany}\.logo \? \(\s*<img src=\{${markCompany}\.logo\}`))
    assert.ok(mark.includes(`${markCompany}.company.charAt(0)`))
  } finally {
    await rm(target, { recursive: true, force: true })
  }
})

test('a template without the shared company mark is refused, not rendered with the reference letter', async () => {
  const target = await mkdtemp(join(tmpdir(), 'adula-brand-'))
  try {
    const files = {
      'package.json': JSON.stringify({ name: 'reference', dependencies: {} }),
      'inertia/layouts/default.tsx': await source('inertia/layouts/default.tsx'),
      'inertia/layouts/workspace.tsx': await source('inertia/layouts/workspace.tsx'),
      'inertia/pages/home.tsx': await source('inertia/pages/home.tsx'),
      'inertia/app.tsx': await source('inertia/app.tsx'),
    }
    await assert.rejects(
      renderProject(
        target,
        { version: '0.0.0', files },
        { name: 'acme', identity: { company: 'شركة أكمي', logoPath: null } }
      ),
      /brand-mark\.tsx/
    )
  } finally {
    await rm(target, { recursive: true, force: true })
  }
})

test('a template whose shell lost a brand anchor is refused, not rendered with the reference brand', async () => {
  const target = await mkdtemp(join(tmpdir(), 'adula-brand-'))
  try {
    const guest = await source('inertia/layouts/default.tsx')
    const anchor = "import { brand as companyBrand } from '../brand'\n"
    assert.ok(guest.startsWith(anchor), 'the guest shell opens with its brand import')
    const files = {
      'package.json': JSON.stringify({ name: 'reference', dependencies: {} }),
      'inertia/layouts/default.tsx': guest.slice(anchor.length),
      'inertia/layouts/workspace.tsx': await source('inertia/layouts/workspace.tsx'),
      'inertia/components/brand-mark.tsx': await source('inertia/components/brand-mark.tsx'),
      'inertia/app.tsx': await source('inertia/app.tsx'),
    }
    await assert.rejects(
      renderProject(
        target,
        { version: '0.0.0', files },
        { name: 'acme', identity: { company: 'شركة أكمي', logoPath: null } }
      ),
      /default\.tsx has no brand anchor/
    )
  } finally {
    await rm(target, { recursive: true, force: true })
  }
})

/** The four shell files and the layout, as the creator receives them from the template. */
const shellFiles = async (layout) => ({
  'package.json': JSON.stringify({ name: 'reference', dependencies: {} }),
  'inertia/layouts/default.tsx': await source('inertia/layouts/default.tsx'),
  'inertia/layouts/workspace.tsx': await source('inertia/layouts/workspace.tsx'),
  'inertia/components/brand-mark.tsx': await source('inertia/components/brand-mark.tsx'),
  'inertia/app.tsx': await source('inertia/app.tsx'),
  'resources/views/inertia_layout.edge': layout,
})

test('a company name with markup or Edge syntax stays plain text in the tab title', async () => {
  const target = await mkdtemp(join(tmpdir(), 'adula-brand-'))
  try {
    const company = `أكمي <b>&</b> {{ secret }} @if(true) $1 'x' "y"`
    await renderProject(
      target,
      {
        version: '0.0.0',
        files: await shellFiles(await source('resources/views/inertia_layout.edge')),
      },
      { name: 'acme', identity: { company, logoPath: null } }
    )
    const layout = await readFile(join(target, 'resources/views/inertia_layout.edge'), 'utf8')
    const title = /<title data-inertia>\s*([^\n]*?)\s*<\/title>/.exec(layout)?.[1] ?? ''
    // Nothing in the title can open a tag, an Edge interpolation or tag, or a pattern.
    assert.doesNotMatch(title, /[<>{}@$&"'](?!#\d+;)/)
    const decoded = title.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    assert.equal(decoded, company)
  } finally {
    await rm(target, { recursive: true, force: true })
  }
})

test('a layout that lost the title anchor is refused, not rendered with the framework name', async () => {
  const target = await mkdtemp(join(tmpdir(), 'adula-brand-'))
  try {
    const layout = (await source('resources/views/inertia_layout.edge')).replace('أدولا', 'AdulaJS')
    await assert.rejects(
      renderProject(
        target,
        { version: '0.0.0', files: await shellFiles(layout) },
        { name: 'acme', identity: { company: 'شركة أكمي', logoPath: null } }
      ),
      /inertia_layout\.edge has no brand anchor/
    )
  } finally {
    await rm(target, { recursive: true, force: true })
  }
})
