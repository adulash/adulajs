import type { Knex } from 'knex'
import { ORG_UNIT_CODE_INDEX } from './schema.js'

/** Where a unit code is unique (ADR 057 §3). */
export type OrgUnitCodeScope = 'system' | 'type'

/** The columns of the code index in each scope. */
const COLUMNS: Record<OrgUnitCodeScope, string> = {
  system: '(lower(code))',
  type: '(type, lower(code))',
}

/** The scope the live code index enforces, `missing` without one, `other` when unrecognised. */
export async function orgUnitCodeIndexScope(
  db: Knex
): Promise<OrgUnitCodeScope | 'missing' | 'other'> {
  const row = await db('pg_indexes')
    .where({ indexname: ORG_UNIT_CODE_INDEX, tablename: 'org_units' })
    .whereRaw('schemaname = current_schema()')
    .first('indexdef')
  if (!row) return 'missing'
  const definition = String(row.indexdef).replaceAll(/\s+/g, ' ')
  if (!/^CREATE UNIQUE INDEX /.test(definition)) return 'other'
  if (/\(type, lower\(\(?code\)?(::text)?\)\)/.test(definition)) return 'type'
  if (/\(lower\(\(?code\)?(::text)?\)\)/.test(definition)) return 'system'
  return 'other'
}

/**
 * Codes several units share in `scope` (at most five), which block that index. Each is named
 * as the earliest unit (lowest id) wrote it, so the answer does not depend on the database
 * collation (min(code) differs between C and en_US).
 */
export async function orgUnitCodeDuplicates(db: Knex, scope: OrgUnitCodeScope) {
  const rows: { code: string; type: string | null }[] = await db('org_units')
    .whereNotNull('code')
    .groupByRaw(scope === 'type' ? 'type, lower(code)' : 'lower(code)')
    .havingRaw('count(*) > 1')
    .select(
      db.raw('(array_agg(code ORDER BY id))[1] AS code'),
      db.raw(scope === 'type' ? 'type AS type' : 'NULL AS type')
    )
    .orderByRaw('min(id)')
    .limit(5)
  return rows.map((row) => (row.type ? `${row.code} (${row.type})` : row.code))
}

/**
 * A project migration that replaces the code index with the declared scope (ADR 057 §3). It
 * refuses to run while units share a code in that scope, and names them.
 */
export function orgUnitCodeMigrationSource(scope: OrgUnitCodeScope) {
  const group = scope === 'type' ? 'type, lower(code)' : 'lower(code)'
  return `import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Unit codes become unique per ${scope === 'type' ? 'unit type' : 'system'} (orgUnitCode.unique: '${scope}', ADR 057 §3).
 * Written by adula:resource:migration org_units.
 */
export default class extends BaseSchema {
  async up() {
    this.defer(async (db) => {
      const duplicates = await db.rawQuery(
        'SELECT (array_agg(code ORDER BY id))[1] AS code FROM org_units WHERE code IS NOT NULL GROUP BY ${group} HAVING count(*) > 1 ORDER BY min(id) LIMIT 5'
      )
      if (duplicates.rows.length)
        throw new Error(
          \`Units share the codes \${duplicates.rows
            .map((row: { code: string }) => row.code)
            .join(', ')} in the declared scope. Change them, then rerun this migration.\`
        )
      await db.rawQuery('DROP INDEX IF EXISTS ${ORG_UNIT_CODE_INDEX}')
      await db.rawQuery('CREATE UNIQUE INDEX ${ORG_UNIT_CODE_INDEX} ON org_units ${COLUMNS[scope]}')
    })
  }
  async down() {
    throw new Error('Use an expand/contract migration')
  }
}
`
}
