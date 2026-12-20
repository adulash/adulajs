import { test } from '@japa/runner'
import knex, { type Knex } from 'knex'
import {
  Assignments,
  ResourceService,
  WorkflowEngine,
  consumeEvent,
  defineWorkflow,
  notifyWithTemplate,
  publishOutbox,
} from '../index.js'
import type { Actor, DomainEvent, WorkflowDefinition } from '../index.js'
import { recordName } from '../src/collaboration/shared.js'
import { admin, db, reader, registry, setup, testConnection } from './helpers.js'
import { addUserProfileColumns, seedActor } from './helpers/actors.js'

/** The approver: reads unit 1.2 orders. */
const manager: Actor = {
  id: 3,
  orgPaths: ['1.2'],
  permissionLevel: 1,
  rules: [{ subject: 'orders', action: 'view' }],
}
/** Reads unit 1.2 orders, but only their total and status: never a title field. */
const restricted: Actor = {
  id: 4,
  orgPaths: ['1.2'],
  permissionLevel: 1,
  rules: [{ subject: 'orders', action: 'view', fields: ['total', 'status'] }],
}
const actors = new Map([admin, reader, manager, restricted].map((actor) => [actor.id, actor]))
const loader = { load: async (id: number) => actors.get(id)! }

/**
 * A pool of two connections that gives up after three seconds: code that holds a
 * transaction and asks the pool for another connection deadlocks against its siblings
 * once enough of them run at the same time, and fails here instead of hanging.
 */
function smallPool(): Knex {
  return knex({
    client: 'pg',
    connection: testConnection,
    pool: { min: 0, max: 2 },
    acquireConnectionTimeout: 3000,
    searchPath: ['adula_test', 'public'],
  })
}

/** Notifies the submitter with the defaults, then the restricted reader with custom wording. */
function notifying(): WorkflowDefinition {
  return defineWorkflow({
    name: 'order_notice',
    version: 1,
    resource: 'orders',
    label: 'إشعار الطلب',
    start: 'tell',
    steps: {
      tell: { type: 'notify', to: 'submitter', next: 'restricted' },
      restricted: {
        type: 'notify',
        to: { users: [restricted.id] },
        variables: () => ({ outcome: 'للاطلاع' }),
        next: 'done',
      },
      done: { type: 'end', outcome: 'completed' },
    },
  })
}

function sla(): WorkflowDefinition {
  return defineWorkflow({
    name: 'order_sla',
    version: 1,
    resource: 'orders',
    label: 'اعتماد بمهلة',
    start: 'review',
    steps: {
      review: {
        type: 'approval',
        label: 'موافقة المدير',
        assignees: { users: [manager.id] },
        sla: { hours: 8 },
        approve: 'approved',
        reject: 'rejected',
      },
      approved: { type: 'end', outcome: 'approved' },
      rejected: { type: 'end', outcome: 'rejected' },
    },
  })
}

/** An approval step addressed to a role that does not exist: the run fails for good. */
function failing(): WorkflowDefinition {
  return defineWorkflow({
    name: 'order_failing',
    version: 1,
    resource: 'orders',
    label: 'اعتماد بلا دور',
    start: 'review',
    steps: {
      review: {
        type: 'approval',
        label: 'موافقة دور غير موجود',
        assignees: { role: 'no_such_role' },
        approve: 'approved',
        reject: 'rejected',
      },
      approved: { type: 'end', outcome: 'approved' },
      rejected: { type: 'end', outcome: 'rejected' },
    },
  })
}

test.group('Record names in notifications (#120)', (group) => {
  let now = new Date('2026-10-10T08:00:00Z')
  const service = () => new ResourceService(db, registry)
  const engine = (definition: WorkflowDefinition) =>
    new WorkflowEngine(
      db,
      registry,
      service(),
      loader,
      new Assignments(db, service(), loader, { now: () => now }),
      [definition],
      { now: () => now }
    )

  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await seedActor(manager, { email: 'manager@example.test', fullName: 'مدير القسم' })
    await seedActor(restricted, { email: 'restricted@example.test', fullName: 'قارئ محدود' })
  })
  group.each.setup(async () => {
    now = new Date('2026-10-10T08:00:00Z')
    await db('workflow_escalations').del()
    await db('workflow_events').del()
    await db('assignments').del()
    await db('workflow_runs').del()
    await db('processed_events').del()
    await db('outbox').del()
    await db('notifications').del()
    await db('message_templates').del()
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

  /** A submitted unit 1.2 order and the title its readers know it by. */
  async function submittedOrder(notes: string) {
    const saved = await service().save('orders', reader, { notes, orgUnitId: 2 })
    const id = Number(saved.id)
    const shown = await service().show('orders', id, admin)
    await service().transition('orders', id, reader, 'submit', shown.data.version)
    const titles = await service().titles('orders', [id], reader)
    const title = titles.get(id)
    if (!title?.includes(notes)) throw new Error(`Unexpected title ${title}`)
    return { id, title }
  }

  test('titles reads on the caller transaction without a second pool connection', async ({
    assert,
  }) => {
    const { id, title } = await submittedOrder('عقد التوريد')
    const small = smallPool()
    try {
      const resources = new ResourceService(small, registry)
      // Six transactions on two connections: a read off the transaction would deadlock.
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () =>
          small.transaction(async (trx) => {
            await trx('orders').where('id', id).forUpdate().first('id')
            const titles = await resources.titles('orders', [id], reader, trx)
            const named = await recordName(resources, 'orders', id, reader, trx)
            return [titles.get(id), named]
          })
        )
      )
      assert.deepEqual(
        results.map((result) => (result.status === 'fulfilled' ? result.value : result.reason)),
        Array(6).fill([title, `«${title}»`])
      )
    } finally {
      await small.destroy()
    }
  })

  test('recordName falls back to #id for a reader without a title or a deleted record', async ({
    assert,
  }) => {
    const { id, title } = await submittedOrder('طلب للأسماء')
    const resources = service()
    assert.equal(await recordName(resources, 'orders', id, manager), `«${title}»`)
    // The restricted reader may view the order, but no field that names it.
    assert.equal(await recordName(resources, 'orders', id, restricted), `#${id}`)
    assert.equal(await recordName(resources, 'missing_resource', id, admin), `#${id}`)
    await db('orders').where('id', id).update({ deleted_at: db.fn.now() })
    assert.equal(await recordName(resources, 'orders', id, admin), `#${id}`)
  })

  test('a workflow notify step names the record by its title for each recipient', async ({
    assert,
  }) => {
    const workflows = engine(notifying())
    const { id, title } = await submittedOrder('طلب التوريد')
    await deliver(workflows)
    const [run] = await workflows.runsFor('orders', id, admin)
    assert.equal(run.status, 'completed', run.lastError ?? '')
    const notices = await db('notifications')
      .where('template_key', 'workflow.decided')
      .orderBy('user_id')
      .select('user_id', 'title', 'body')
    assert.deepEqual(notices, [
      {
        user_id: reader.id,
        title: `إشعار الطلب: الطلبات «${title}»`,
        body: 'إشعار الطلب — tell',
      },
      // Custom variables replace only what they name; the reader without a title sees #id.
      {
        user_id: restricted.id,
        title: `للاطلاع: الطلبات #${id}`,
        body: 'إشعار الطلب — restricted',
      },
    ])
  })

  test('SLA reminders and overdue notices name the record by its title', async ({ assert }) => {
    const workflows = engine(sla())
    const { title } = await submittedOrder('طلب بمهلة')
    await deliver(workflows)
    now = new Date('2026-10-10T14:00:00Z')
    assert.deepEqual(await workflows.evaluateSla(), { reminded: 1, escalated: 0 })
    now = new Date('2026-10-10T16:00:00Z')
    assert.deepEqual(await workflows.evaluateSla(), { reminded: 0, escalated: 1 })
    const notices = await db('notifications')
      .whereIn('template_key', ['workflow.sla_due_soon', 'workflow.sla_overdue'])
      .orderBy('id')
      .select('template_key', 'body')
    assert.deepEqual(
      notices.map((notice) => notice.template_key),
      ['workflow.sla_due_soon', 'workflow.sla_overdue']
    )
    assert.include(notices[0].body, `— الطلبات «${title}»، الموعد 2026-10-10 16:00 UTC`)
    assert.include(notices[1].body, `— الطلبات «${title}»، كان الموعد 2026-10-10 16:00 UTC`)
  })

  test('a run that fails for good tells the submitter which record by its title', async ({
    assert,
  }) => {
    const workflows = engine(failing())
    const { id, title } = await submittedOrder('طلب يتعثر')
    await deliver(workflows)
    const [run] = await workflows.runsFor('orders', id, admin)
    assert.equal(run.status, 'failed')
    const notices = await db('notifications')
      .where('template_key', 'workflow.failed')
      .select('user_id', 'body', 'resource', 'record_id')
    assert.lengthOf(notices, 1)
    assert.equal(notices[0].user_id, reader.id)
    assert.deepEqual([notices[0].resource, notices[0].record_id], ['orders', id])
    // «<الكيان> «title» — <error>»: the error is the run's own reason.
    assert.equal(notices[0].body, `الطلبات «${title}» — ${run.lastError}`)
    assert.include(notices[0].body, 'no_such_role')
  })

  test('callers that pass only id still read #id; an explicit record wins', async ({ assert }) => {
    await notifyWithTemplate(db, reader.id, 'comment.created', {
      author: 'سارة',
      resource: 'الطلبات',
      id: 42,
      excerpt: 'تمت المراجعة',
    })
    await notifyWithTemplate(db, reader.id, 'comment.created', {
      author: 'سارة',
      resource: 'الطلبات',
      id: 42,
      record: '«ORD-42»',
      excerpt: 'تمت المراجعة',
    })
    const titles = await db('notifications').orderBy('id').pluck('title')
    assert.deepEqual(titles, ['تعليق جديد على الطلبات #42', 'تعليق جديد على الطلبات «ORD-42»'])
  })
})
