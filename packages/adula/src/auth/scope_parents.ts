import type { Resource } from '../resource/types.js'
import { scopeParents } from '../resource/define_resource.js'
import type { Rule } from './ability.js'

type ScopeRule = Pick<Rule, 'subject' | 'action' | 'inverted'>

/** A scope-inheriting child that a role may write without any view rule on one parent. */
export type ScopeParentGap = {
  /** The child resource declared with `scope: { from, or }`. */
  resource: string
  /** The belongsTo field that names the parent. */
  field: string
  /** The parent resource the role needs `view` on. */
  parent: string
  /** Whether the field is `scope.from` or one of `scope.or`. */
  declared: 'scope.from' | 'scope.or'
}

/**
 * True when an allow rule on the subject (or `all`) grants one of the wanted actions or
 * `manage`. Deny rules never grant, and conditions are not inspected: a conditional rule
 * still counts (#140).
 */
function grants(rules: readonly ScopeRule[], subject: string, wanted: readonly string[]) {
  return rules.some((rule) => {
    const actions = Array.isArray(rule.action) ? rule.action : [rule.action]
    return (
      !rule.inverted &&
      (rule.subject === subject || rule.subject === 'all') &&
      actions.some((action) => action === 'manage' || wanted.includes(action))
    )
  })
}

/**
 * A child declared with `scope: { from, or }` takes its unit from a parent, so creating or
 * updating it needs `view` on every parent it may take it from (ADR 029). Returns, for one
 * role's rules, each child the role may create or update and each listed parent it has no
 * view rule on, in resource order then `from` before `or` (#149). The doctor, the installer
 * and the roles screen share this check.
 */
export function scopeParentGaps(
  resources: readonly Pick<Resource, 'name' | 'fields' | 'scope'>[],
  rules: readonly ScopeRule[]
): ScopeParentGap[] {
  const gaps: ScopeParentGap[] = []
  for (const child of resources) {
    if (!child.scope || !grants(rules, child.name, ['create', 'update'])) continue
    for (const key of scopeParents(child)) {
      const field = child.fields[key]
      if (field?.type !== 'belongsTo') continue
      if (!grants(rules, field.resource, ['view']))
        gaps.push({
          resource: child.name,
          field: key,
          parent: field.resource,
          declared: key === child.scope.from ? 'scope.from' : 'scope.or',
        })
    }
  }
  return gaps
}
