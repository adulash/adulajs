import { BaseCommand, args } from '@adonisjs/core/ace'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import type { ResourceRegistry } from '../src/resource/registry.js'
import { embeddedResource } from '../src/commands/snapshot.js'
import {
  additionMigrationSource,
  describeDrift,
  missingStandardColumns,
  resourceAddition,
  schemaDrift,
} from '../src/database/schema_diff.js'
import { orgUnitCodeIndexScope, orgUnitCodeMigrationSource } from '../src/database/org_unit_code.js'

/**
 * Writes an additive migration with what the database lacks for a resource: new
 * columns, join tables and unique indexes (see alterResourceTable). Only the new pieces
 * are embedded, so migrations that already ran stay unchanged.
 */
export default class ResourceMigration extends BaseCommand {
  static commandName = 'adula:resource:migration'
  static description =
    'Write an additive migration for the columns, join tables and unique indexes a resource table lacks'
  static options = { startApp: true }
  @args.string({ description: 'Resource name, or org_units for the unit code index' })
  declare name: string
  async run() {
    const { default: db } = await import('@adonisjs/lucid/services/db')
    const { registry } = (await this.app.import('#start/modules')) as {
      registry: ResourceRegistry
    }
    if (this.name === 'org_units') return this.orgUnitCode(db, registry)
    let resource
    try {
      resource = registry.get(this.name)
    } catch {
      this.logger.error(`Unknown resource: ${this.name}. Register it in its module first.`)
      this.exitCode = 1
      return
    }
    const drift = await schemaDrift(db.connection().getWriteClient(), resource)
    if (drift.missingTable) {
      this.logger.error(
        `${this.name} has no table yet: run its create-migration with migration:run first.`
      )
      this.exitCode = 1
      return
    }
    for (const entry of drift.wrongTypes)
      this.logger.warning(
        `${this.name}.${entry.column} is ${entry.actual}, the definition expects ${entry.expected}; types are never changed automatically (write an expand/contract migration).`
      )
    const addition = resourceAddition(resource, drift)
    // Standard columns are not fields: the version column is `addVersion` in the addition
    // (#138); the others need a hand-written expand migration and fail the command.
    const standard = missingStandardColumns(drift)
    for (const column of standard.unsupported) {
      this.logger.error(
        `${this.name}.${column} is missing and cannot be generated: write an expand migration by hand.`
      )
      this.exitCode = 1
    }
    if (!Object.keys(addition).length && !standard.statements.length) {
      if (standard.unsupported.length) return
      this.logger.info(
        `${this.name}: the database already has every column, join table and unique index.`
      )
      return
    }
    // Next to the resource's create-migration, or in its module's migrations folder.
    let folder = `app/modules/${registry.owner(this.name)}/migrations`
    const migrations = await new MigrationRunner(db, this.app, { direction: 'up' }).getList()
    for (const entry of migrations)
      for (const extension of ['.ts', '.js'])
        try {
          const source = await readFile(this.app.makePath(`${entry.name}${extension}`), 'utf8')
          if (embeddedResource(source) === this.name) folder = dirname(entry.name)
          break
        } catch {}
    const file = `${folder}/${Date.now()}_alter_${this.name}.ts`
    await mkdir(this.app.makePath(folder), { recursive: true })
    await writeFile(
      this.app.makePath(file),
      additionMigrationSource(this.name, addition, standard.statements),
      {
        flag: 'wx',
      }
    )
    for (const line of describeDrift(drift)) this.logger.info(line)
    this.logger.success(file)
    this.logger.info('Review the migration, then run migration:run after the deployment backup.')
  }

  /**
   * The unit code index in the declared scope (ADR 057 §3): writes a project migration under
   * database/migrations when the live index differs from `orgUnitCode.unique`.
   */
  private async orgUnitCode(
    db: typeof import('@adonisjs/lucid/services/db').default,
    registry: ResourceRegistry
  ) {
    const scope = registry.orgUnitCodeScope()
    const client = db.connection().getWriteClient()
    const live = await orgUnitCodeIndexScope(client)
    if (live === 'missing' && !(await client.schema.hasColumn('org_units', 'code'))) {
      this.logger.error('org_units has no code column yet: run node ace migration:run first.')
      this.exitCode = 1
      return
    }
    if (live === scope) {
      this.logger.info(`org_units: the code index is already unique per ${scope}.`)
      return
    }
    const file = `database/migrations/${Date.now()}_org_unit_code_${scope}.ts`
    await mkdir(this.app.makePath('database/migrations'), { recursive: true })
    await writeFile(this.app.makePath(file), orgUnitCodeMigrationSource(scope), { flag: 'wx' })
    this.logger.info(`org_units: the code index is ${live}; orgUnitCode.unique is '${scope}'.`)
    this.logger.success(file)
    this.logger.info('Review the migration, then run migration:run after the deployment backup.')
  }
}
