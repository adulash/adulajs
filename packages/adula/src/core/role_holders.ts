import type { Knex } from 'knex'
import { signInEnabledSql } from './sign_in.js'

/** One role a user holds at a unit; see RoleHolders.of. */
export type RoleHolding = {
  roleId: number
  /** The role's stable key (roles.key); null for a role created without one. */
  key: string | null
  name: string
  /** The unit the role is assigned at, or null for a deployment-wide assignment. */
  unitPath: string | null
}

/**
 * Options of RoleHolders queries. An object, so later filters (for example people
 * without sign-in, ADR 058) are added without breaking callers.
 */
export type RoleHoldersOptions = {
  /** Read on this connection or transaction instead of the service's. */
  db?: Knex
  /**
   * Keep only holders who can sign in and act (ADR 058): a person without sign-in holds
   * roles like anyone, and is returned unless this is set. With it, `at` moves on to the
   * nearest level that has such a holder.
   */
  canSignIn?: boolean
}

// ltree labels (letters, digits, _ and -); the kit's own paths are id chains like 1.2.4.
const UNIT_PATH = /^[\w-]{1,1000}(\.[\w-]{1,1000})*$/

function validPath(value: string) {
  if (typeof value !== 'string' || !UNIT_PATH.test(value))
    throw new Error(`Invalid organizational unit path: ${String(value)}`)
  return value
}

/** A role reference is its stable key; for compatibility a display name also matches. */
export async function roleIdOf(db: Knex, reference: string): Promise<number | null> {
  const byKey = await db('roles').where('key', reference).first('id')
  if (byKey) return Number(byKey.id)
  const byName = await db('roles').where('name', reference).first('id')
  return byName ? Number(byName.id) : null
}

/**
 * Active holders of a role assigned (`user_roles.org_unit_id`) at one of the units at
 * `paths` or at an ancestor, from the nearest level that has any. Deployment-wide
 * assignments do not count. The single implementation behind RoleHolders.at and the
 * workflow engine's `{ manager: roleKey }` target (ADR 044).
 */
export async function nearestRoleHolders(
  db: Knex,
  role: string,
  paths: readonly string[],
  exclude: readonly number[] = [],
  options: { canSignIn?: boolean } = {}
): Promise<number[]> {
  if (!paths.length) return []
  const roleId = await roleIdOf(db, role)
  if (roleId === null) return []
  const rows = await db('user_roles as ur')
    .join('org_units as o', 'o.id', 'ur.org_unit_id')
    .join('users as u', 'u.id', 'ur.user_id')
    .where('ur.role_id', roleId)
    .whereNotIn('ur.user_id', [...exclude])
    .whereNull('u.disabled_at')
    .whereRaw(options.canSignIn ? signInEnabledSql('u') : 'true')
    .whereRaw('o.path @> ANY (?::ltree[])', [paths.map(validPath)])
    .select('ur.user_id', db.raw('nlevel(o.path) AS depth'))
  const nearest = Math.max(...rows.map((row) => Number(row.depth)))
  return [
    ...new Set(
      rows.filter((row) => Number(row.depth) === nearest).map((row) => Number(row.user_id))
    ),
  ].sort((a, b) => a - b)
}

/**
 * Who holds which role in the organization tree. Applications ask it instead of
 * computing «the role in this unit» from global roles.
 */
export class RoleHolders {
  constructor(private db: Knex) {}

  /**
   * Active users holding `role` (its key; a display name also matches, as in workflows) at
   * the unit at `unitPath`: those it is assigned
   * to at that unit, or, when none, at the nearest ancestor unit that has holders. The
   * same rule as the workflow `{ manager: roleKey }` target. Deployment-wide assignments
   * are not per-unit and do not count. An unknown role has no holders. The path is matched
   * by its ancestors whether or not a unit has that exact path, so '1.2.999' answers
   * with the holders of 1.2. A malformed path throws. Sorted ids.
   */
  at(unitPath: string, role: string, options: RoleHoldersOptions = {}): Promise<number[]> {
    return nearestRoleHolders(options.db ?? this.db, role, [unitPath], [], {
      canSignIn: options.canSignIn,
    })
  }

  /**
   * The roles `userId` holds effective at the unit at path `unit`: those assigned at that
   * unit or an ancestor, nearest first, then deployment-wide ones (`unitPath` null). A
   * disabled user holds none. Asymmetry with `at`: a deployment-wide assignment counts
   * here, but never makes its holder a unit's holder in `at`. Membership is not checked;
   * record access additionally intersects role scope with the user's units (ADR 002).
   */
  async of(userId: number, unit: string, options: RoleHoldersOptions = {}): Promise<RoleHolding[]> {
    const path = validPath(unit)
    if (!Number.isSafeInteger(userId) || userId <= 0) return []
    const db = options.db ?? this.db
    const rows = await db('user_roles as ur')
      .join('roles as r', 'r.id', 'ur.role_id')
      .join('users as u', 'u.id', 'ur.user_id')
      .leftJoin('org_units as o', 'o.id', 'ur.org_unit_id')
      .where('ur.user_id', userId)
      .whereNull('u.disabled_at')
      .whereRaw(options.canSignIn ? signInEnabledSql('u') : 'true')
      .where((scope) => scope.whereNull('ur.org_unit_id').orWhereRaw('o.path @> ?::ltree', [path]))
      .orderByRaw('nlevel(o.path) DESC NULLS LAST')
      .orderBy('r.id')
      .select('r.id', 'r.key', 'r.name', 'o.path')
    const seen = new Set<string>()
    const holdings: RoleHolding[] = []
    for (const row of rows) {
      const holding: RoleHolding = {
        roleId: Number(row.id),
        key: row.key === null || row.key === undefined ? null : String(row.key),
        name: String(row.name),
        unitPath: row.path === null || row.path === undefined ? null : String(row.path),
      }
      const id = `${holding.roleId}:${holding.unitPath}`
      if (seen.has(id)) continue
      seen.add(id)
      holdings.push(holding)
    }
    return holdings
  }
}
