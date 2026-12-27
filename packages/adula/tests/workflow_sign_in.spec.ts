import { test } from '@japa/runner'
import {
  Assignments,
  ResourceService,
  WorkflowEngine,
  consumeEvent,
  defineWorkflow,
  publishOutbox,
} from '../index.js'
import type { Actor, DomainEvent, Recipients, StepSla, WorkflowDefinition } from '../index.js'
import { admin, db, reader, registry, setup } from './helpers.js'
import { addUserProfileColumns, seedActor } from './helpers/actors.js'

/**
 * ADR 058 §3: a workflow step whose only role holder cannot sign in behaves exactly as if
 * the role had no holder, and no notification is delivered to that person.
 */

const viewOrders = [{ subject: 'orders', action: 'view' }]
/** The approver; in the org tree they sit in unit 4 (1.2.4), below unit 2. */
const approver: Actor = { id: 3, orgPaths: ['1.2'], permissionLevel: 1, rules: viewOrders }
/** The only holder of the tested role, at unit 2 (1.2): may read the order. */
const holder: Actor = { id: 5, orgPaths: ['1.2'], permissionLevel: 1, rules: viewOrders }
const actors = new Map([admin, reader, approver, holder].map((actor) => [actor.id, actor]))

const START = new Date('2026-10-10T08:00:00Z')
const HOUR = 3600000

/** One approval step addressed to `assignees` with the given SLA, then an end step. */
function approvalFlow(assignees: Recipients, sla?: StepSla): WorkflowDefinition {
  return defineWorkflow({
    name: 'sign_in_approval',
    version: 1,
    resource: 'orders',
    label: 'اعتماد',
    start: 'review',
    steps: {
      review: {
        type: 'approval',
        label: 'موافقة',
        assignees,
        ...(sla ? { sla } : {}),
        approve: 'approved',
        reject: 'rejected',
      },
      approved: { type: 'end', outcome: 'approved' },
      rejected: { type: 'end', outcome: 'rejected' },
    },
  })
}

/** One notify step addressed to `to`, then an end step. */
function notifyFlow(to: Recipients): WorkflowDefinition {
  return defineWorkflow({
    name: 'sign_in_notify',
    version: 1,
    resource: 'orders',
    label: 'إشعار',
    start: 'tell',
    steps: {
      tell: { type: 'notify', label: 'إبلاغ', to, next: 'done' },
      done: { type: 'end', outcome: 'completed' },
    },
  })
}

test.group('Workflow steps and persons without sign-in (ADR 058 §3)', (group) => {
  let now = START
  const clock = () => now
  const service = () => new ResourceService(db, registry)
  const loader = { load: async (id: number) => actors.get(id)! }
  const assignments = () => new Assignments(db, service(), loader, { now: clock })
  const engine = (definition: WorkflowDefinition) =>
    new WorkflowEngine(db, registry, service(), loader, assignments(), [definition], {
      now: clock,
    })

  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    // The starter's users migration of ADR 058 §8.
    await db.raw(
      'ALTER TABLE users ADD COLUMN password varchar, ADD COLUMN sign_in_enabled boolean NOT NULL DEFAULT true'
    )
    await seedActor(approver, { email: 'approver@example.test', fullName: 'المعتمد' })
    await seedActor(holder, { email: 'holder@example.test', fullName: 'صاحب الدور' })
  })
  group.each.setup(async () => {
    now = START
    await db('workflow_escalations').del()
    await db('workflow_events').del()
    await db('assignments').del()
    await db('workflow_runs').del()
    await db('processed_events').del()
    await db('outbox').del()
    await db('notifications').del()
    await db('user_roles').del()
    await db('user_org_units').del()
    await db('roles').del()
    await db('users').where('id', holder.id).update({ sign_in_enabled: true })
    await db('user_org_units').insert({ user_id: approver.id, org_unit_id: 4 })
  })

  async function deliver(workflows: WorkflowEngine) {
    const events: DomainEvent[] = []
    await publishOutbox(db, {
      dispatch: async (_, payload) => {
        events.push(payload as unknown as DomainEvent)
      },
    })
    for (const event of events)
      for (const listener of workflows.listeners()) await consumeEvent(db, listener, event)
  }

  /** Submits a unit 1.2 order and returns its run. */
  async function submit(workflows: WorkflowEngine) {
    const saved = await service().save('orders', reader, { notes: 'طلب', orgUnitId: 2 })
    const shown = await service().show('orders', Number(saved.id), admin)
    await service().transition('orders', Number(saved.id), reader, 'submit', shown.data.version)
    await deliver(workflows)
    const [run] = await workflows.runsFor('orders', Number(saved.id), admin)
    return run
  }

  /** A role with the given key; `holder` holds it at unit 2 when `held`. */
  async function role(key: string, held: boolean) {
    const [created] = await db('roles')
      .insert({ name: `دور ${key}`, key })
      .returning('id')
    if (held)
      await db('user_roles').insert({ user_id: holder.id, role_id: created.id, org_unit_id: 2 })
  }

  const stopSignIn = () => db('users').where('id', holder.id).update({ sign_in_enabled: false })
  const noticesTo = (userId: number) => db('notifications').where('user_id', userId)

  /** What an SLA escalation recorded for the run, without row ids and timestamps. */
  async function escalation(runId: string) {
    const rows = await db('workflow_escalations').where({ run_id: runId })
    const [logged] = await db('workflow_events')
      .where({ run_id: runId, event: 'sla_escalated' })
      .orderBy('id')
    const open = await db('assignments')
      .where({ workflow_run_id: runId, status: 'open' })
      .orderBy('id')
    return {
      escalations: rows.map((row) => ({
        level: row.level,
        action: row.action,
        targets: row.targets,
      })),
      logged: logged?.detail,
      open: open.map((row) => row.assignee_id),
    }
  }

  /** Runs one overdue SLA escalation of `escalate` and returns what it recorded. */
  async function escalate(policy: StepSla['escalate']) {
    await db('notifications').del()
    now = START
    const workflows = engine(
      approvalFlow({ users: [approver.id] }, { hours: 1, dueSoonHours: 0, escalate: policy })
    )
    const run = await submit(workflows)
    if (run.status !== 'waiting') throw new Error(`Run not waiting: ${run.status} ${run.lastError}`)
    now = new Date(START.getTime() + 2 * HOUR)
    const result = await workflows.evaluateSla()
    return { result, recorded: await escalation(run.id) }
  }

  test('an SLA notify to the manager role whose only holder cannot sign in escalates as with no holder', async ({
    assert,
  }) => {
    const policy: StepSla['escalate'] = { action: 'notify', to: { manager: 'dept_head' } }
    // The baseline: the role exists and nobody holds it.
    await role('dept_head', false)
    const none = await escalate(policy)
    assert.deepEqual(none.result, { reminded: 0, escalated: 1 })
    assert.deepEqual(none.recorded.logged, {
      action: 'overdue',
      late: [approver.id],
      targets: [],
      reason: 'no eligible escalation target',
    })

    // The only holder cannot sign in: the same record, and no notice reaches them.
    await db('roles').del()
    await role('dept_head', true)
    await stopSignIn()
    const stopped = await escalate(policy)
    assert.deepEqual(stopped, none)
    assert.lengthOf(await noticesTo(holder.id), 0)

    // Control: the same holder with sign-in is told.
    await db('users').where('id', holder.id).update({ sign_in_enabled: true })
    const enabled = await escalate(policy)
    assert.deepEqual(enabled.recorded.logged, {
      action: 'notify',
      late: [approver.id],
      targets: [holder.id],
    })
    assert.lengthOf(await noticesTo(holder.id).where('template_key', 'workflow.sla_escalated'), 1)
  })

  test('an SLA reassign to a role whose only holder cannot sign in escalates as with no holder', async ({
    assert,
  }) => {
    const policy: StepSla['escalate'] = { action: 'reassign', to: { role: 'backup' } }
    await role('backup', false)
    const none = await escalate(policy)
    assert.deepEqual(none.recorded, {
      escalations: [{ level: 'overdue', action: 'overdue', targets: [] }],
      logged: {
        action: 'overdue',
        late: [approver.id],
        targets: [],
        reason: 'no eligible escalation target',
      },
      // The approval stays with the approver.
      open: [approver.id],
    })

    await db('roles').del()
    await role('backup', true)
    await stopSignIn()
    const stopped = await escalate(policy)
    assert.deepEqual(stopped, none)
    assert.lengthOf(await noticesTo(holder.id), 0)

    // Control: with sign-in the holder receives the approval.
    await db('users').where('id', holder.id).update({ sign_in_enabled: true })
    const enabled = await escalate(policy)
    assert.deepEqual(enabled.recorded.open, [holder.id])
  })

  test('an approval step whose only role holder cannot sign in fails as with no holder', async ({
    assert,
  }) => {
    await role('reviewer', false)
    const workflows = engine(approvalFlow({ role: 'reviewer' }))
    const none = await submit(workflows)
    assert.equal(none.status, 'failed')
    assert.include(none.lastError, 'the recipients resolve to no active user')

    await db('roles').del()
    await role('reviewer', true)
    await stopSignIn()
    const stopped = await submit(workflows)
    assert.equal(stopped.status, none.status)
    assert.equal(stopped.attempts, none.attempts)
    assert.equal(stopped.lastError, none.lastError)
    assert.lengthOf(await db('assignments').where('assignee_id', holder.id), 0)
    assert.lengthOf(await noticesTo(holder.id), 0)

    // Control: with sign-in the holder receives the approval.
    await db('users').where('id', holder.id).update({ sign_in_enabled: true })
    const enabled = await submit(workflows)
    assert.equal(enabled.status, 'waiting')
    assert.lengthOf(await db('assignments').where('assignee_id', holder.id), 1)
  })

  test('a notify step never delivers to a role holder who cannot sign in', async ({ assert }) => {
    await role('watcher', true)
    await stopSignIn()
    const workflows = engine(notifyFlow({ role: 'watcher' }))
    const stopped = await submit(workflows)
    assert.equal(stopped.status, 'completed')
    assert.lengthOf(await noticesTo(holder.id), 0)

    // Control: with sign-in the holder is told.
    await db('users').where('id', holder.id).update({ sign_in_enabled: true })
    const enabled = await submit(workflows)
    assert.equal(enabled.status, 'completed')
    assert.lengthOf(await noticesTo(holder.id).where('template_key', 'workflow.decided'), 1)
  })
})
