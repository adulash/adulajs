export default {
  rules: {
    'no-cross-module-controller': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          forbidden: 'Modules communicate through events, not cross-module controller imports.',
        },
      },
      create(context) {
        return {
          ImportDeclaration(node) {
            const owner = context.filename
              .replaceAll('\\', '/')
              .match(/app\/modules\/([^/]+)\//)?.[1]
            const target = String(node.source.value).match(
              /(?:#modules\/|modules\/)([^/]+)\/controllers\//
            )?.[1]
            if (owner && target && owner !== target)
              context.report({ node, messageId: 'forbidden' })
          },
        }
      },
    },
    // An application imports another application only through its declared public surface,
    // modules/<app>/public.ts (#236). Static imports, re-exports and dynamic imports are
    // checked, in alias (#modules/<app>/...) and relative form.
    'no-cross-module-import': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          forbidden:
            'Import the {{target}} application only through its public surface ({{target}}/public.ts), never {{path}}.',
        },
      },
      create(context) {
        const file = context.filename.replaceAll('\\', '/')
        // The rightmost modules/<name>/ segment names the module the file belongs to.
        const owner = file.match(/^(?:.*\/)?modules\/([^/]+)\//)?.[1]
        if (!owner) return {}
        const directory = file.slice(0, file.lastIndexOf('/'))
        // The module and the path inside it that a source names, or undefined outside modules.
        // Only alias (#...) and relative specifiers can name a module of this system; the
        // target must be a file inside a module directory, not one beside the modules.
        const resolve = (source) => {
          if (!source.startsWith('.') && !source.startsWith('#')) return undefined
          let path = source
          if (source.startsWith('.')) {
            const parts = []
            for (const part of `${directory}/${source}`.split('/')) {
              if (part === '..') parts.pop()
              else if (part !== '.' && part !== '') parts.push(part)
            }
            path = parts.join('/')
          }
          const match = path.match(/^(?:.*[/#])?modules\/([^/]+)\/(.+)$/)
          return match ? { module: match[1], inner: match[2] } : undefined
        }
        const check = (node, source) => {
          if (typeof source !== 'string') return
          const target = resolve(source)
          if (!target || target.module === owner) return
          if (/^public(?:\.[cm]?[jt]s)?$/.test(target.inner)) return
          context.report({
            node,
            messageId: 'forbidden',
            data: { target: target.module, path: source },
          })
        }
        return {
          ImportDeclaration: (node) => check(node, node.source.value),
          ExportNamedDeclaration: (node) => node.source && check(node, node.source.value),
          ExportAllDeclaration: (node) => check(node, node.source.value),
          ImportExpression: (node) =>
            node.source.type === 'Literal' && check(node, node.source.value),
        }
      },
    },
    'no-direct-to-json': {
      meta: {
        type: 'problem',
        schema: [],
        messages: { forbidden: 'Use the AdulaJS serialize contract rather than toJSON().' },
      },
      create(context) {
        return {
          CallExpression(node) {
            if (
              node.callee.type === 'MemberExpression' &&
              node.callee.property.type === 'Identifier' &&
              node.callee.property.name === 'toJSON'
            )
              context.report({ node, messageId: 'forbidden' })
          },
        }
      },
    },
    'no-system-save-in-controllers': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          forbidden:
            'systemSave and rehome skip role rules. Call them from listeners or module services after an explicit authorization, never from a controller or route.',
        },
      },
      create(context) {
        const file = context.filename.replaceAll('\\', '/')
        // Request handlers act for a user, so their writes go through save() and its rules.
        if (!/(?:^|\/)(?:app\/controllers|app\/modules\/[^/]+\/controllers)\/|(?:^|\/)start\/routes\./.test(file))
          return {}
        return {
          CallExpression(node) {
            if (
              node.callee.type === 'MemberExpression' &&
              node.callee.property.type === 'Identifier' &&
              ['systemSave', 'rehome'].includes(node.callee.property.name)
            )
              context.report({ node, messageId: 'forbidden' })
          },
        }
      },
    },
    'no-core-patching': {
      meta: {
        type: 'problem',
        schema: [],
        messages: { forbidden: 'Do not patch installed AdulaJS packages or use patch-package.' },
      },
      create(context) {
        return {
          Literal(node) {
            if (
              typeof node.value === 'string' &&
              /patch-package|node_modules[/\\](?:@adula|adula)(?:[/\\]|$)/.test(node.value)
            )
              context.report({ node, messageId: 'forbidden' })
          },
        }
      },
    },
  },
}
