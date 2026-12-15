import type { Knex } from 'knex'
import { buildAbility, type Rule } from '../auth/ability.js'
import { signInEnabledSql } from './sign_in.js'

/** The roles-matrix subject of structural changes (ADR 057 §5). */
export const STRUCTURE_SUBJECT = 'core.org_units'

/** One action per structural operation; `manage` grants them all. */
export const STRUCTURE_ACTIONS = ['create', 'rename', 'code', 'retype', 'move', 'delete'] as const
export type StructureAction = (typeof STRUCTURE_ACTIONS)[number]

/** A role assignment that carries structural rules: its unit's path, null deployment-wide. */
type Grant = { path: string | null; rules: Rule[] }

/** The parent path of a unit path (`1.2.4` → `1.2`), null for a root. */
export function parentPath(path: string): string | null {
  const cut = path.lastIndexOf('.')
  return cut === -1 ? null : path.slice(0, cut)
}

/**
 * What one person may change in the structure (ADR 057 §5). A **position** is the path of
 * the parent under which a unit sits or will sit, null for the root level. The system
 * administrator (`manage all` deployment-wide) acts anywhere. Anyone else acts at a position
 * that has a parent, through a role assigned deployment-wide or at a strict ancestor of that
 * position: the grandparent of the unit or higher. An assignment at the position itself, at
 * a sibling or below never qualifies.
 */
export class StructureRights {
  constructor(
    readonly administrator: boolean,
    private grants: Grant[]
  ) {}

  /** Nobody: a missing, disabled or sign-in-stopped person. */
  static none() {
    return new StructureRights(false, [])
  }

  can(action: StructureAction, position: string | null): boolean {
    if (this.administrator) return true
    // Units at the root level, or directly under a root, have no grandparent.
    if (position === null || !position.includes('.')) return false
    const rules = this.grants
      .filter((grant) => grant.path === null || position.startsWith(`${grant.path}.`))
      .flatMap((grant) => grant.rules)
    return rules.length > 0 && buildAbility(rules).can(action, STRUCTURE_SUBJECT)
  }

  /** The structural actions allowed at a position, in matrix order. */
  actionsAt(position: string | null): StructureAction[] {
    return STRUCTURE_ACTIONS.filter((action) => this.can(action, position))
  }

  /** Whether the person holds any structural action anywhere, which opens the screen. */
  any(): boolean {
    if (this.administrator) return true
    return this.grants.some((grant) => {
      const ability = buildAbility(grant.rules)
      return STRUCTURE_ACTIONS.some((action) => ability.can(action, STRUCTURE_SUBJECT))
    })
  }

  /**
   * Whether the person holds a structural action deployment-wide (not as the administrator).
   * Owner's decision 2b on ADR 057 §5: such a person enrols a second factor like an
   * administrator before using the structure screen.
   */
  deploymentWide(): boolean {
    return this.grants.some((grant) => {
      if (grant.path !== null) return false
      const ability = buildAbility(grant.rules)
      return STRUCTURE_ACTIONS.some((action) => ability.can(action, STRUCTURE_SUBJECT))
    })
  }

  /**
   * The paths whose subtrees the person may change: null for the whole tree (the
   * administrator or a deployment-wide grant), else the units of their assignments.
   */
  reach(): string[] | null {
    if (this.administrator) return null
    const paths: string[] = []
    for (const grant of this.grants) {
      const ability = buildAbility(grant.rules)
      if (!STRUCTURE_ACTIONS.some((action) => ability.can(action, STRUCTURE_SUBJECT))) continue
      if (grant.path === null) return null
      paths.push(grant.path)
    }
    return paths
  }
}

/** Whether a rule row carries conditions or a field list. */
function narrowing(row: { conditions: unknown; fields: unknown }) {
  const conditional =
    row.conditions !== null &&
    row.conditions !== undefined &&
    !(typeof row.conditions === 'object' && !Object.keys(row.conditions).length)
  const limited = Array.isArray(row.fields) && row.fields.length > 0
  return { conditional, limited }
}

/**
 * The structural rule as CASL reads it, narrowed to what the structure may use:
 *
 * - rules on `core.org_units`, and `manage all` (which covers every subject);
 * - another action on `all` (`create all` for a data-entry role) never grants a structural
 *   change: the permission is a rule on `core.org_units` (ADR 057 §5);
 * - a granting rule with conditions or fields grants nothing, because a unit is not a
 *   record the conditions could be checked against; a refusing rule with conditions
 *   refuses outright, so a narrowed refusal never turns into a grant.
 */
function structuralRule(row: {
  subject: string
  action: string
  inverted: boolean
  conditions: unknown
  fields: unknown
}): Rule | null {
  const scoped = row.subject === STRUCTURE_SUBJECT
  if (!scoped && row.subject !== 'all') return null
  const { conditional, limited } = narrowing(row)
  if (row.inverted) {
    if (limited) return null
    return { subject: row.subject, action: row.action, inverted: true }
  }
  if (conditional || limited) return null
  if (!scoped && row.action !== 'manage') return null
  return { subject: row.subject, action: row.action }
}

/**
 * Reads a person's structural rights fresh (ADR 057 §5): `user_roles` and `role_rules` as
 * they are now, never the cached actor, so a write that holds the tree lock decides on the
 * rows it sees. Disabled persons and persons without sign-in (ADR 058) hold nothing.
 */
export async function structureRights(db: Knex, actorId: number): Promise<StructureRights> {
  const user = await db('users as u')
    .where('u.id', actorId)
    .first(
      db.raw("(to_jsonb(u) ->> 'disabled_at') IS NULL AS active"),
      db.raw(`${signInEnabledSql('u')} AS sign_in`)
    )
  if (!user || !user.active || !user.sign_in) return StructureRights.none()
  const rows = await db('user_roles as ur')
    .join('role_rules as rr', 'rr.role_id', 'ur.role_id')
    .leftJoin('org_units as o', 'o.id', 'ur.org_unit_id')
    .where('ur.user_id', actorId)
    .whereIn('rr.subject', ['all', STRUCTURE_SUBJECT])
    .select(
      'ur.id as assignment',
      'ur.org_unit_id',
      db.raw('o.path::text AS path'),
      'rr.subject',
      'rr.action',
      'rr.inverted',
      'rr.conditions',
      'rr.fields'
    )
    .orderBy(['ur.id', 'rr.id'])
  const grants = new Map<number, Grant>()
  const deploymentWide: Rule[] = []
  for (const row of rows) {
    // An assignment whose unit is gone grants nothing.
    if (row.org_unit_id !== null && !row.path) continue
    const assignment = Number(row.assignment)
    const grant = grants.get(assignment) ?? {
      path: row.org_unit_id === null ? null : String(row.path),
      rules: [],
    }
    grants.set(assignment, grant)
    const rule = structuralRule(row)
    if (rule) grant.rules.push(rule)
    const { conditional, limited } = narrowing(row)
    if (row.org_unit_id === null && row.subject === 'all' && !conditional && !limited)
      deploymentWide.push({ subject: 'all', action: row.action, inverted: row.inverted })
  }
  // The administrator: the same `manage all` decision as the admin middleware.
  const administrator =
    deploymentWide.length > 0 && buildAbility(deploymentWide).can('manage', 'all')
  return new StructureRights(
    administrator,
    [...grants.values()].filter((grant) => grant.rules.length)
  )
}
