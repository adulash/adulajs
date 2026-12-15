import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Finding } from './doctor.js'

/** The project-owned domain model the domain-architect skill writes (#214, #215). */
export const DOMAIN_MODEL_PATH = 'docs/domain-model.md'

/** Splits a Markdown table row into trimmed cells; `\|` stays inside a cell. */
function cells(line: string) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim())
}

/**
 * The rows of the first table under a `## <heading>` section, keyed by the header cells in
 * lower case, or undefined when the section has no table.
 */
export function domainModelTable(markdown: string, heading: string) {
  // A heading or table inside a fenced code block is an example, never the model.
  let fenced = false
  const lines = markdown.split(/\r?\n/).map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced
      return ''
    }
    return fenced ? '' : line
  })
  const title = (line: string) => /^##\s+(.*?)[\s#]*$/.exec(line.trim())?.[1]?.toLowerCase()
  const start = lines.findIndex((line) => title(line) === heading.toLowerCase())
  if (start < 0) return undefined
  const table: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line.trim())) break
    if (line.trim().startsWith('|')) table.push(line)
    else if (table.length) break
  }
  if (table.length < 2 || !/^\|?\s*:?-+:?\s*(\||$)/.test(table[1].trim())) return undefined
  const header = cells(table[0]).map((cell) => cell.toLowerCase())
  return table.slice(2).map((line) => {
    const row = cells(line)
    return Object.fromEntries(header.map((name, index) => [name, row[index] ?? '']))
  })
}

/** Identifiers written in backticks inside one cell. */
const named = (cell: string | undefined) =>
  [...(cell ?? '').matchAll(/`([^`]+)`/g)].map((match) => match[1].trim()).filter(Boolean)

/**
 * Compares the registry with docs/domain-model.md: every registered resource must be listed
 * in the Resources table, and every concept of the Concepts table must have exactly one owner
 * resource. A system without the file (one upgrading from an earlier minor release) is warned,
 * not failed, until its domain architect writes the model; a file without the tables fails.
 */
export function assessDomainModel(
  markdown: string | undefined,
  resources: readonly { name: string; features?: readonly string[] }[]
): Finding {
  const check = 'domain.model'
  if (markdown === undefined)
    return {
      check,
      status: 'warn',
      message: `${DOMAIN_MODEL_PATH} is missing; write it with the domain-architect skill (.agents/skills/adula-domain-architect/SKILL.md) from node_modules/adula/build/agent/domain-model.template.md and list every registered resource. Once it exists, an unlisted resource or a concept without exactly one owner resource fails this check`,
    }
  const listed = domainModelTable(markdown, 'Resources')
  const concepts = domainModelTable(markdown, 'Concepts')
  const problems: string[] = []
  if (!listed) problems.push('it has no table under "## Resources"')
  if (!concepts) problems.push('it has no table under "## Concepts"')
  if (listed) {
    const names = new Set(listed.flatMap((row) => named(row.resource).slice(0, 1)))
    const missing = resources.map((resource) => resource.name).filter((name) => !names.has(name))
    if (missing.length)
      problems.push(
        `registered resources missing from Resources: ${missing.map((name) => `\`${name}\``).join(', ')}`
      )
    // A resource that declares `features` (ADR 063) names exactly those, each with its reason.
    const rows = new Map(listed.map((row) => [named(row.resource)[0], row]))
    const differing = resources.flatMap((resource) => {
      const row = rows.get(resource.name)
      if (!resource.features || !row) return []
      const written = new Set(named(row['record features']))
      const declared = new Set(resource.features)
      const same =
        written.size === declared.size && [...declared].every((feature) => written.has(feature))
      return same
        ? []
        : [
            `\`${resource.name}\` declares ${[...declared].map((feature) => `\`${feature}\``).join(', ') || 'no features'}`,
          ]
    })
    if (differing.length)
      problems.push(
        `Record features must name each declared feature in backticks with its reason: ${differing.join('; ')}`
      )
  }
  if (concepts) {
    const owners = new Map<string, { label: string; resources: Set<string> }>()
    for (const row of concepts) {
      const label = Object.values(row)[0] ?? ''
      const key = label.replace(/\s+/g, ' ').trim().toLowerCase()
      if (!key) continue
      const entry = owners.get(key) ?? { label, resources: new Set<string>() }
      for (const resource of named(row['owner resource'])) entry.resources.add(resource)
      owners.set(key, entry)
    }
    const ownerless = [...owners.values()].filter((entry) => entry.resources.size === 0)
    if (ownerless.length)
      problems.push(
        `concepts without an owner resource in backticks: ${ownerless.map((entry) => entry.label).join('; ')}`
      )
    const shared = [...owners.values()].filter((entry) => entry.resources.size > 1)
    if (shared.length)
      problems.push(
        `concepts owned by more than one resource: ${shared
          .map(
            (entry) =>
              `${entry.label} (${[...entry.resources].map((name) => `\`${name}\``).join(', ')})`
          )
          .join('; ')}`
      )
  }
  return {
    check,
    status: problems.length ? 'fail' : 'pass',
    message: problems.length
      ? `${DOMAIN_MODEL_PATH} does not cover the registry; ${problems.join('; ')}. The domain architect (.agents/skills/adula-domain-architect/SKILL.md) decides each resource and concept owner, and the owner approves a change of owner`
      : `Every registered resource is listed in ${DOMAIN_MODEL_PATH} and every concept has one owner resource`,
  }
}

/** Reads docs/domain-model.md under the application root and assesses it. */
export async function diagnoseDomainModel(
  root: string,
  resources: readonly { name: string; features?: readonly string[] }[]
): Promise<Finding> {
  let markdown: string | undefined
  try {
    markdown = await readFile(join(root, DOMAIN_MODEL_PATH), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      return {
        check: 'domain.model',
        status: 'fail',
        message: `${DOMAIN_MODEL_PATH} cannot be read: ${(error as Error).message}`,
      }
  }
  return assessDomainModel(markdown, resources)
}
