import { BaseCommand, args } from '@adonisjs/core/ace'
import { readFile, writeFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import type { ResourceRegistry } from '../src/resource/registry.js'
import {
  deferLaterRelations,
  deferredAddition,
  deferredMigrationName,
  deferredMigrationSource,
  embeddedResource,
  resourceSnapshot,
  rewriteResourceSnapshot,
} from '../src/commands/snapshot.js'

/**
 * Rewrites the definition embedded in a resource's generated create-migration from the
 * current resource, while that migration has not run yet (#20). A migration that already
 * ran is never edited: change the table with a new expand migration instead. A relation to
 * a table created by a later create-migration goes to a deferred migration that runs after
 * that table is created (#99), so migration:run succeeds without editing the files.
 *
 * @deprecated Use adula:resource:migration after the create-migration ran (ADR 045).
 */
export default class ResourceSnapshot extends BaseCommand {
  static commandName = 'adula:resource:snapshot'
  static description =
    "Refresh a pending generated create-migration from the resource's current definition"
  static options = { startApp: true }
  @args.string({ description: 'Resource name' }) declare name: string
  async run() {
    this.logger.warning(
      'adula:resource:snapshot is deprecated (ADR 045): run the create-migration as scaffolded, then add later fields with node ace adula:resource:migration <name>.'
    )
    const { default: db } = await import('@adonisjs/lucid/services/db')
    const { registry } = (await this.app.import('#start/modules')) as {
      registry: ResourceRegistry
    }
    let resource
    try {
      resource = registry.get(this.name)
    } catch {
      this.logger.error(`Unknown resource: ${this.name}. Register it in its module first.`)
      this.exitCode = 1
      return
    }
    const migrations = await new MigrationRunner(db, this.app, { direction: 'up' }).getList()
    const matches: { name: string; file: string; source: string; pending: boolean }[] = []
    const embedded: { name: string; resource?: string }[] = []
    // Pending deferred migrations of this resource written by an earlier run (#99).
    const deferredFiles: string[] = []
    for (const entry of migrations) {
      embedded.push({ name: entry.name })
      for (const extension of ['.ts', '.js'])
        try {
          const file = `${entry.name}${extension}`
          const source = await readFile(this.app.makePath(file), 'utf8')
          embedded[embedded.length - 1].resource = embeddedResource(source)
          if (embeddedResource(source) === this.name)
            matches.push({ name: entry.name, file, source, pending: entry.status === 'pending' })
          if (entry.status === 'pending' && deferredAddition(source)?.resource === this.name)
            deferredFiles.push(file)
          break
        } catch {}
    }
    const pending = matches.filter((match) => match.pending)
    if (!pending.length) {
      this.logger.error(
        matches.length
          ? `${matches[0].file} already ran; never edit it. Add an expand migration for the new columns instead.`
          : `No generated create-migration embeds ${this.name}.`
      )
      this.exitCode = 1
      return
    }
    // A relation to a table created by a later migration would fail its foreign key on a
    // fresh database (#99): keep it out of the create-migration and write it to a migration
    // that runs right after the latest such table is created.
    const full = resourceSnapshot(resource)
    const written = new Set<string>()
    for (const match of pending) {
      const { snapshot, deferred } = deferLaterRelations(full, match.name, embedded)
      await writeFile(
        this.app.makePath(match.file),
        rewriteResourceSnapshot(match.source, snapshot)
      )
      this.logger.success(match.file)
      if (!deferred) continue
      const file = `${deferredMigrationName(deferred)}${extname(match.file)}`
      await writeFile(this.app.makePath(file), deferredMigrationSource(this.name, deferred))
      written.add(file)
      for (const link of deferred.links)
        this.logger.warning(
          `${link.field} links ${link.target}, whose create-migration ${link.migration} runs later: ${file} adds it once both tables exist.`
        )
      this.logger.success(file)
    }
    // A deferred migration of an earlier run that is no longer needed (or moved) adds nothing.
    for (const file of deferredFiles)
      if (!written.has(file)) {
        await writeFile(this.app.makePath(file), deferredMigrationSource(this.name))
        this.logger.info(`${file} no longer adds anything; you may delete it.`)
      }
    this.logger.info(
      'Update the model, factory and contract fixture to the same fields, then run migration:run.'
    )
  }
}
