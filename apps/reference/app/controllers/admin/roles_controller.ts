import type { HttpContext } from '@adonisjs/core/http'
import { RolesAdmin, type RoleDetail } from 'adula'
import { adula } from '#services/adula'
import { actorId, knex, mutate, positiveId, wantsJson } from './support.js'

const service = () => new RolesAdmin(knex(), adula().registry)

/** One sentence per scope-parent gap, for the message after a rule is saved or removed (#149). */
function warningText(warnings: RoleDetail['warnings']) {
  return warnings
    .map(
      (warning) =>
        `لا يستطيع مستخدمو الدور حفظ «${warning.resourceLabel}» قبل منح الدور «عرض» على «${warning.parentLabel}».`
    )
    .join(' ')
}

/**
 * Saves or removes a rule, then re-reads the role: the JSON answer carries its warnings and
 * the page message names each child and the parent that still needs «عرض» (#149).
 */
async function withScopeWarnings(
  ctx: HttpContext,
  success: string,
  run: (id: number) => Promise<unknown>
) {
  let warnings: RoleDetail['warnings'] = []
  const response = await mutate(
    ctx,
    async () => {
      const id = positiveId(ctx.params.id)
      const data = await run(id)
      const role = await service().get(id)
      warnings = role.warnings
      return data
    },
    success
  )
  if (wantsJson(ctx)) return { ...(response as { data: unknown }), warnings }
  if (warnings.length) ctx.session.flash('success', `${success}. ${warningText(warnings)}`)
  return response
}

export default class RolesController {
  async index(ctx: HttpContext) {
    const roles = await service().list()
    if (wantsJson(ctx)) return { data: roles }
    return ctx.inertia.render('admin/roles/index', { roles })
  }

  async store(ctx: HttpContext) {
    return mutate(
      ctx,
      () =>
        service().create(actorId(ctx), {
          name: ctx.request.input('name'),
          key: ctx.request.input('key'),
          permissionLevel: ctx.request.input('permissionLevel'),
        }),
      'تم إنشاء الدور'
    )
  }

  async show(ctx: HttpContext) {
    const role = await service().get(positiveId(ctx.params.id))
    const matrix = service().matrix()
    if (wantsJson(ctx)) return { data: role, matrix }
    return ctx.inertia.render('admin/roles/show', { role, matrix })
  }

  async update(ctx: HttpContext) {
    const id = positiveId(ctx.params.id)
    return mutate(
      ctx,
      async () => {
        const { name, key, permissionLevel } = ctx.request.only(['name', 'key', 'permissionLevel'])
        if (key !== undefined) await service().setKey(actorId(ctx), id, key)
        if (name !== undefined) await service().rename(actorId(ctx), id, name)
        if (permissionLevel !== undefined)
          await service().setPermissionLevel(actorId(ctx), id, Number(permissionLevel))
      },
      'تم تحديث الدور'
    )
  }

  async destroy(ctx: HttpContext) {
    return mutate(
      ctx,
      () => service().delete(actorId(ctx), positiveId(ctx.params.id)),
      'تم حذف الدور',
      '/admin/roles'
    )
  }

  async setRule(ctx: HttpContext) {
    return withScopeWarnings(ctx, 'تم حفظ القاعدة', (id) =>
      service().setRule(
        actorId(ctx),
        id,
        ctx.request.only(['subject', 'action', 'inverted', 'conditions', 'fields'])
      )
    )
  }

  async removeRule(ctx: HttpContext) {
    return withScopeWarnings(ctx, 'تم حذف القاعدة', (id) =>
      service().removeRule(actorId(ctx), id, positiveId(ctx.params.rule))
    )
  }
}
