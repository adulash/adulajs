import type { Knex } from 'knex'

/** Display rows of organization units: name, code and the title «name (CODE)» (ADR 057 §4). */
export async function unitTitles(db: Knex, ids: readonly number[]) {
  const units = await db('org_units')
    .whereIn('id', [...new Set(ids)])
    .select('id', 'name', db.raw("to_jsonb(org_units) ->> 'code' AS code"))
  return units.map((unit) => ({
    id: Number(unit.id),
    name: String(unit.name),
    code: (unit.code as string | null) ?? null,
    _title: unit.code ? `${unit.name} (${unit.code})` : String(unit.name),
  }))
}
