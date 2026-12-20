import type { HttpContext } from '@adonisjs/core/http'
import { AdulaError, type Actor } from 'adula'
import { adula, requestActor } from '#services/adula'
import { positiveId, wantsJson } from '#controllers/admin/support'

type Tab = 'all' | 'approvals' | 'assigned' | 'closed' | 'by_me'
const tabs: Record<
  Tab,
  { status: 'open' | 'done' | 'all'; kind?: 'approval' | 'task'; role?: 'assigner' }
> = {
  all: { status: 'open' },
  approvals: { status: 'open', kind: 'approval' },
  assigned: { status: 'open', kind: 'task' },
  closed: { status: 'done' },
  // Tasks the user assigned to others, open and closed (#129). Manual tasks only: a
  // workflow approval records its submitter as the assigner.
  by_me: { status: 'all', kind: 'task', role: 'assigner' },
}

/**
 * "My tasks": manual assignments and workflow approvals in one list with tabs (#35), the
 * tasks the user assigned to others (#129), and record assignments. AdulaJS re-authorizes each record.
 */
export default class AssignmentsController {
  async mine(ctx: HttpContext) {
    return this.#run(ctx, async (actor) => {
      const requested = ctx.request.input('tab')
      const cursor = ctx.request.input('cursor')
      // ?task=<id> focuses one task, as a notification opens it: found while open or
      // closed, it picks the tab and joins the first page even when older than it.
      const task = Number(ctx.request.input('task'))
      const focusing = Number.isSafeInteger(task) && task > 0 && !cursor
      const find = async (status: 'open' | 'done') => {
        const found = await adula().assignments.mine(actor, { status, assignmentId: task })
        return found.data[0] ?? null
      }
      const focused = focusing ? ((await find('open')) ?? (await find('done'))) : null
      // Earlier links used ?status=open|done.
      const tab: Tab =
        typeof requested === 'string' && Object.hasOwn(tabs, requested)
          ? (requested as Tab)
          : focused
            ? focused.status === 'open'
              ? 'all'
              : 'closed'
            : ctx.request.input('status') === 'done'
              ? 'closed'
              : 'all'
      const page = await adula().assignments.mine(actor, { ...tabs[tab], cursor })
      if (focused && !page.data.some((item) => item.id === focused.id))
        page.data = [focused, ...page.data]
      // Decision steps name their outcomes on the run: load the runs of this page's rows,
      // for the first page and for every "load more" page alike.
      const runIds = page.data
        .filter((item) => item.canDecide && item.workflowRunId)
        .map((item) => item.workflowRunId!)
      const runs = await adula().workflows.inbox(actor, { runIds })
      const decisions = Object.fromEntries(runs.map((run) => [run.id, run]))
      if (wantsJson(ctx)) return { ...page, decisions }
      return ctx.inertia.render('work/my_tasks', {
        assignments: page,
        tab,
        decisions,
        // The task a notification opened; `missing` when it is no longer the reader's.
        focus: focusing ? { id: task, missing: !focused } : null,
      })
    })
  }

  async complete(ctx: HttpContext) {
    return this.#run(ctx, async (actor) => {
      await adula().assignments.complete(ctx.params.assignment, actor, 'done', {
        note: ctx.request.input('note'),
      })
      return { data: true }
    })
  }

  async cancel(ctx: HttpContext) {
    return this.#run(ctx, async (actor) => {
      await adula().assignments.complete(ctx.params.assignment, actor, 'cancelled', {
        note: ctx.request.input('note'),
      })
      return { data: true }
    })
  }

  async forRecord(ctx: HttpContext) {
    return this.#run(ctx, async (actor) => ({
      data: await adula().assignments.forRecord(
        ctx.params.resource,
        positiveId(ctx.params.id),
        actor
      ),
    }))
  }

  async store(ctx: HttpContext) {
    return this.#run(ctx, async (actor) =>
      ctx.response.created({
        data: await adula().assignments.assign(
          ctx.params.resource,
          positiveId(ctx.params.id),
          actor,
          {
            assigneeId: ctx.request.input('assigneeId'),
            title: ctx.request.input('title'),
            note: ctx.request.input('note'),
            dueOn: ctx.request.input('dueOn'),
          }
        ),
      })
    )
  }

  async #run(ctx: HttpContext, action: (actor: Actor) => Promise<unknown>) {
    try {
      return await action(await requestActor(ctx))
    } catch (error) {
      if (error instanceof AdulaError)
        return ctx.response
          .status(error.status)
          .send({ error: { code: error.code, message: error.message } })
      if (error instanceof Error && error.message.startsWith('Unknown resource'))
        return ctx.response.notFound({
          error: { code: 'E_NOT_FOUND', message: 'الكيان غير موجود' },
        })
      throw error
    }
  }
}
