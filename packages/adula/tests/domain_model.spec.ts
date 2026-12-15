import { test } from '@japa/runner'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { assessDomainModel, diagnoseDomainModel } from '../index.js'

const template = await readFile(
  new URL('../agent/domain-model.template.md', import.meta.url),
  'utf8'
)
const resources = [{ name: 'employees' }, { name: 'leave_requests' }]

/** The shipped template with rows added under a section's table. */
function model(rows: { concepts?: string[]; resources?: string[] }) {
  const add = (text: string, header: string, lines: string[] = []) => {
    const separator = text.indexOf('\n', text.indexOf('\n', text.indexOf(header)) + 1)
    return (
      text.slice(0, separator + 1) +
      lines.map((line) => `${line}\n`).join('') +
      text.slice(separator + 1)
    )
  }
  return add(
    add(template, '| Concept | Owner application |', rows.concepts),
    '| Resource | Application |',
    rows.resources
  )
}

const complete = {
  concepts: [
    '| Employee (الموظف) | employees | `employees` | leave_requests | — |',
    '| Leave request | employees | `leave_requests` | — | Extends employees (rung 4). |',
  ],
  resources: [
    '| `employees` | employees | Employee | Comments: decisions on files | 5: first application |',
    '| `leave_requests` | employees | Leave request | None | 4: a resource of employees; a field cannot hold several leaves |',
  ],
}

test.group('Domain model check', () => {
  test('passes when every registered resource is listed and each concept has one owner', ({
    assert,
  }) => {
    const finding = assessDomainModel(model(complete), resources)
    assert.equal(finding.check, 'domain.model')
    assert.equal(finding.status, 'pass', finding.message)
  })

  test('a resource that declares features names exactly those in Record features', ({ assert }) => {
    const declared = [{ name: 'employees', features: ['comments'] }, { name: 'leave_requests' }]
    const named = model({
      ...complete,
      resources: [
        '| `employees` | employees | Employee | `comments`: decisions on files | 5: first application |',
        complete.resources[1],
      ],
    })
    assert.equal(assessDomainModel(named, declared).status, 'pass')
    // Prose without the feature in backticks, or another feature, does not match the definition.
    const finding = assessDomainModel(model(complete), declared)
    assert.equal(finding.status, 'fail')
    assert.include(finding.message, '`employees` declares `comments`')
    const none = assessDomainModel(named, [{ name: 'employees', features: [] }, declared[1]])
    assert.include(none.message, '`employees` declares no features')
  })

  test('fails on a registered resource missing from the Resources table', ({ assert }) => {
    const finding = assessDomainModel(
      model({ ...complete, resources: complete.resources.slice(0, 1) }),
      resources
    )
    assert.equal(finding.status, 'fail')
    assert.include(finding.message, 'registered resources missing from Resources: `leave_requests`')
    // A resource named only in another column, or in prose, is not listed.
    const prose = model(complete).replace(
      '| `leave_requests` | employees |',
      '| Leave | `leave_requests` |'
    )
    assert.equal(assessDomainModel(prose, resources).status, 'fail')
    // The empty template of a new system fails as soon as an application registers a resource.
    assert.equal(assessDomainModel(template, resources).status, 'fail')
    assert.equal(assessDomainModel(template, []).status, 'pass')
  })

  test('fails on a concept owned by two resources, in one row or in two', ({ assert }) => {
    const oneRow = assessDomainModel(
      model({
        ...complete,
        concepts: ['| Employee | employees | `employees`, `staff_profiles` | — | — |'],
      }),
      resources
    )
    assert.equal(oneRow.status, 'fail')
    assert.include(oneRow.message, 'Employee (`employees`, `staff_profiles`)')
    const twoRows = assessDomainModel(
      model({
        ...complete,
        concepts: [
          '| Employee | employees | `employees` | — | — |',
          '| employee  | workload | `workload_staff` | — | — |',
        ],
      }),
      resources
    )
    assert.equal(twoRows.status, 'fail')
    assert.include(twoRows.message, '`employees`, `workload_staff`')
    const ownerless = assessDomainModel(
      model({ ...complete, concepts: ['| Employee | employees | employees | — | — |'] }),
      resources
    )
    assert.equal(ownerless.status, 'fail')
    assert.include(ownerless.message, 'concepts without an owner resource in backticks: Employee')
    // The same owner written twice is still one owner.
    const repeated = model({
      ...complete,
      concepts: [
        '| Employee | employees | `employees` | — | — |',
        '| Employee | employees | `employees` | x | — |',
      ],
    })
    assert.equal(assessDomainModel(repeated, resources).status, 'pass')
  })

  test('fails when a table is missing and warns, without failing, when the file is absent', async ({
    assert,
  }) => {
    const noTable = model(complete).replace('## Resources', '## Records')
    const finding = assessDomainModel(noTable, resources)
    assert.equal(finding.status, 'fail')
    assert.include(finding.message, 'no table under "## Resources"')
    // A file that exists without the tables fails: only an absent file is warned.
    const other = assessDomainModel('# Domain\n\nCustomers belong to sales.\n', resources)
    assert.equal(other.status, 'fail')
    assert.include(other.message, 'no table under "## Concepts"')
    // Tables inside fenced examples are not the model; GFM variants of the real ones are.
    const fenced = '```md\n' + model(complete) + '\n```\n'
    assert.equal(assessDomainModel(fenced, resources).status, 'fail')
    const variants = model(complete)
      .replace('## Resources', '##  Resources ##')
      .replace('|---|---|---|---|---|\n| `employees`', '|:--|--|--|--|--|\n| `employees`')
    const parsed = assessDomainModel(variants, resources)
    assert.equal(parsed.status, 'pass', parsed.message)
    const root = await mkdtemp(join(tmpdir(), 'adula-domain-'))
    try {
      const absent = await diagnoseDomainModel(root, resources)
      assert.equal(absent.status, 'warn')
      assert.include(absent.message, 'domain-architect')
      await mkdir(join(root, 'docs'))
      await writeFile(join(root, 'docs/domain-model.md'), model(complete).replaceAll('\n', '\r\n'))
      const present = await diagnoseDomainModel(root, resources)
      assert.equal(present.status, 'pass', present.message)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
