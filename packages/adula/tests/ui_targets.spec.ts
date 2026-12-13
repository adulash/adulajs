import { test } from '@japa/runner'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import {
  SHELL_FILES,
  SHELL_ITEM,
  assertInstallTarget,
  assertNoSourceDirectory,
  assertRegistryItem,
  isUiTarget,
} from '../src/commands/ui_targets.js'

// adula:ui writes only named targets (ADR 007, #245); these are its refusals.
test.group('adula:ui install targets', (group) => {
  let root: string
  group.each.setup(async () => {
    root = await mkdtemp(join(tmpdir(), 'adula-ui-targets-'))
  })
  group.each.teardown(async () => {
    const local = relative(tmpdir(), root)
    if (isAbsolute(local) || local.startsWith('..') || !local.startsWith('adula-ui-targets-'))
      throw new Error('Refusing to remove a path outside the test directory')
    await rm(root, { recursive: true, force: true })
  })
  const shell = { target: 'inertia/layouts/workspace.tsx', type: 'registry:file' }
  const component = { target: 'inertia/components/ui/button.tsx', type: 'registry:ui' }

  test('the allow-list names files, never a directory', ({ assert }) => {
    assert.isTrue(isUiTarget('inertia/components/ui/button.tsx'))
    for (const file of SHELL_FILES) {
      assert.match(file, /^inertia\/(layouts|components)\/[a-z0-9_/-]+\.tsx?$/)
      assert.isTrue(isUiTarget(file))
    }
    assert.equal(new Set(SHELL_FILES).size, SHELL_FILES.length)
    for (const target of [
      'inertia/layouts',
      'inertia/layouts/',
      'inertia/components',
      'inertia/layouts/other.tsx',
      'inertia/pages/home.tsx',
      'inertia/components/account/profile.tsx',
      'inertia/components/ui/nested/button.tsx',
      'inertia/components/ui/../../app.tsx',
      'inertia/brand.ts',
      'start/routes.ts',
      '/etc/passwd',
    ])
      assert.isFalse(isUiTarget(target), target)
  })

  test('a component and a shell file inside the application pass', async ({ assert }) => {
    assert.equal(await assertInstallTarget(root, component), join(root, component.target))
    assert.equal(await assertInstallTarget(root, shell), join(root, shell.target))
    await mkdir(join(root, 'inertia/layouts'), { recursive: true })
    await writeFile(join(root, shell.target), 'export default null\n')
    assert.equal(await assertInstallTarget(root, shell), join(root, shell.target))
  })

  test('a target outside the allow-list or of the wrong kind is refused', async ({ assert }) => {
    for (const target of ['inertia/pages/home.tsx', '../outside.tsx', 'inertia/layouts', undefined])
      await assert.rejects(
        () => assertInstallTarget(root, { target, type: 'registry:file' }),
        /outside the allowed targets/
      )
    // A shell file is written verbatim; a component goes through the shadcn transforms.
    await assert.rejects(
      () => assertInstallTarget(root, { ...shell, type: 'registry:ui' }),
      /unexpected type/
    )
    await assert.rejects(
      () => assertInstallTarget(root, { ...component, type: 'registry:file' }),
      /unexpected type/
    )
  })

  test('a directory linked outside the application is refused', async ({ assert }) => {
    const outside = await mkdtemp(join(tmpdir(), 'adula-ui-targets-outside-'))
    try {
      await mkdir(join(root, 'inertia'), { recursive: true })
      await symlink(outside, join(root, 'inertia/layouts'), 'junction')
      await assert.rejects(() => assertInstallTarget(root, shell), /resolves outside/)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  test('only the shell item writes shell files, and nothing depends on it', ({ assert }) => {
    const pins = { 'lucide-react': '1.47.0', '@tanstack/react-table': '9.2.4' }
    assert.doesNotThrow(() =>
      assertRegistryItem(
        SHELL_ITEM,
        { files: [shell], dependencies: ['lucide-react@1.47.0'] },
        pins
      )
    )
    // `add all` and `add <component>` never reach a layout, directly or through a dependency.
    assert.throws(
      () => assertRegistryItem('button', { files: [component, shell] }, pins),
      /cannot write the shell file/
    )
    assert.throws(
      () => assertRegistryItem('button', { registryDependencies: ['dialog', SHELL_ITEM] }, pins),
      /cannot depend on the workspace shell/
    )
  })

  test('every npm package is the exact version the registry pins', ({ assert }) => {
    const pins = { 'lucide-react': '1.47.0', '@tanstack/react-table': '9.2.4' }
    assert.doesNotThrow(() =>
      assertRegistryItem(
        'data-table',
        { dependencies: ['lucide-react@1.47.0', '@tanstack/react-table@9.2.4'] },
        pins
      )
    )
    for (const spec of [
      'lucide-react@1.48.0',
      'lucide-react@^1.47.0',
      'lucide-react',
      'left-pad@1.3.0',
      'lucide-react@git+https://example.test/x.git',
      'lucide-react@file:../x',
      'alias@npm:lucide-react@1.47.0',
      42,
    ])
      assert.throws(
        () => assertRegistryItem('button', { dependencies: [spec] }, pins),
        /unpinned package/,
        String(spec)
      )
  })

  test('an application with a src folder is refused', async ({ assert }) => {
    await assertNoSourceDirectory(root)
    await mkdir(join(root, 'src'))
    await assert.rejects(() => assertNoSourceDirectory(root), /src folder/)
  })

  test('a target that is itself a symbolic link is refused', async ({ assert }) => {
    await mkdir(join(root, 'inertia/layouts'), { recursive: true })
    await writeFile(join(root, 'elsewhere.tsx'), 'export default null\n')
    try {
      await symlink(join(root, 'elsewhere.tsx'), join(root, shell.target), 'file')
    } catch (error) {
      // Windows grants file links to administrators and developer mode only.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return
      throw error
    }
    await assert.rejects(() => assertInstallTarget(root, shell), /symbolic link/)
  })
})
