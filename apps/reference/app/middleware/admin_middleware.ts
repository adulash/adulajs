import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import {
  NotificationsAdmin,
  OrgUnitsAdmin,
  UserInvitations,
  buildAbility,
  hasFeature,
  isBackupStale,
} from 'adula'
import { IMPERSONATOR_KEY, adula, requestActor } from '#services/adula'
import { activeImpersonation } from '#services/impersonation'
import { setupPending } from '#services/initial_setup'
import { refuseTwoFactorRequired, twoFactorRequirementUnmet } from '#services/two_factor'

export { IMPERSONATOR_KEY }

export async function isAdministrator(userId: number) {
  const runtime = adula()
  const actor = await runtime.actors.load(userId)
  return buildAbility(actor.rules, runtime.registry.all()).can('manage', 'all')
}

async function countRows(table: string, where: Record<string, string | number>) {
  const [row] = await db.connection().getWriteClient()(table).where(where).count('* as count')
  return Number(row?.count ?? 0)
}

/**
 * The «مهامي» badge. A failing record check (a resource whose table is missing, a database
 * error) hides the badge instead of failing every page, and never falls back to a raw count:
 * the count is null, so the badge stays hidden and the overview offers to try again.
 */
async function openTasks(userId: number): Promise<number | null> {
  const runtime = adula()
  try {
    const actor = await runtime.actors.load(userId)
    // The counting code of the «مهامي» list, without loading a page of rows (#156).
    const { open } = await runtime.assignments.openCounts(actor)
    return open
  } catch (error) {
    logger.error({ err: error, userId }, 'my tasks badge count failed')
    return null
  }
}

/** Whether the actor can create any resource that offers import (ADR 063). */
async function canImport(userId: number) {
  const runtime = adula()
  const actor = await runtime.actors.load(userId)
  const ability = buildAbility(actor.rules, runtime.registry.all())
  return runtime.registry
    .all()
    .some(
      (resource) =>
        hasFeature(resource, 'import') &&
        resource.actions.includes('create') &&
        ability.can('create', resource.name)
    )
}

/** Shell props for every Inertia page: navigation signals, backup bar, bell and impersonation. */
export async function sharedAdminProps(ctx: HttpContext) {
  const { auth, session } = ctx as Partial<HttpContext>
  const userId = auth?.user?.id
  const knex = db.connection().getWriteClient()
  const isAdmin = userId ? await isAdministrator(userId) : false
  const backupStale = isAdmin && (await isBackupStale(knex))
  const failedRuns = isAdmin ? await countRows('workflow_runs', { status: 'failed' }) : 0
  return {
    isAdmin: ctx.inertia.always(isAdmin),
    /** Failed workflows and a stale backup: a badge on the single administration entry. */
    adminAlerts: ctx.inertia.always(failedRuns + (backupStale ? 1 : 0)),
    setupPending: ctx.inertia.always(isAdmin && (await setupPending())),
    canImport: ctx.inertia.always(userId ? await canImport(userId) : false),
    // The same count as «مهامي»: items the user may act on today, after the record check,
    // so the badge never counts work on records the user can no longer open. It costs one
    // grouped query plus one record check per record (up to 1000), so it is deferred: the
    // page renders first, and partial reloads compute it only when they ask for it (#156).
    openTasks: ctx.inertia.defer(async () => (userId ? await openTasks(userId) : 0)),
    canInviteUsers: ctx.inertia.always(
      userId ? await new UserInvitations(knex).canInvite(userId) : false
    ),
    // Opens the structure screen from the sidebar for a holder of a structural action who is
    // not the administrator (ADR 057 §5).
    canManageStructure: ctx.inertia.always(
      userId && !isAdmin
        ? await new OrgUnitsAdmin(knex, adula().registry)
            .rights(userId)
            .then((rights) => rights.any())
        : false
    ),
    backupWarning: ctx.inertia.always(backupStale),
    unreadNotifications: ctx.inertia.always(
      userId ? await new NotificationsAdmin(knex).unreadCount(userId) : 0
    ),
    impersonating: ctx.inertia.always(Boolean(activeImpersonation({ session, auth }))),
    // Whether the assistant panel shows (ADR 052); no settings or key reach the browser.
    assistant: ctx.inertia.always(
      userId
        ? await adula().assistant.status(await requestActor(ctx))
        : { available: false, noticeAccepted: false }
    ),
  }
}

export default class AdminMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const user = ctx.auth.getUserOrFail()
    if (!(await isAdministrator(user.id))) {
      if (ctx.request.accepts(['html', 'json']) === 'json')
        return ctx.response.forbidden({
          error: { code: 'E_FORBIDDEN', message: 'هذه المنطقة للمديرين فقط' },
        })
      ctx.response.status(403)
      return ctx.response.send(await ctx.inertia.render('admin/forbidden', {}))
    }
    // An administrator without a second factor enrols before using the administration.
    if (await twoFactorRequirementUnmet(user.id, { administrator: true }))
      return refuseTwoFactorRequired(ctx, {
        message: 'فعّل التحقق بخطوتين لحسابك قبل استخدام لوحة الإدارة.',
      })
    return next()
  }
}
