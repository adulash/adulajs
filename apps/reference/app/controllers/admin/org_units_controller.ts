import type { HttpContext } from '@adonisjs/core/http'
import { OrgUnitsAdmin } from 'adula'
import { adula } from '#services/adula'
import { actorId, knex, mutate, optionalId, positiveId, wantsJson } from './support.js'

const service = () => new OrgUnitsAdmin(knex(), adula().registry)

export default class OrgUnitsController {
  async index(ctx: HttpContext) {
    const units = await service().tree()
    // Declared unit types (ADR 057 §1); without them the type stays free text.
    const types = service().types() ?? null
    if (wantsJson(ctx)) return { data: units, types }
    return ctx.inertia.render('admin/org_units/index', { units, types })
  }

  async store(ctx: HttpContext) {
    return mutate(
      ctx,
      () =>
        service().create(actorId(ctx), {
          parentId: optionalId(ctx.request.input('parentId')),
          name: ctx.request.input('name'),
          type: ctx.request.input('type'),
          code: ctx.request.input('code') ?? null,
        }),
      'تمت إضافة الوحدة'
    )
  }

  async update(ctx: HttpContext) {
    return mutate(
      ctx,
      () => service().rename(actorId(ctx), positiveId(ctx.params.id), ctx.request.input('name')),
      'تمت إعادة التسمية'
    )
  }

  async retype(ctx: HttpContext) {
    return mutate(
      ctx,
      () => service().retype(actorId(ctx), positiveId(ctx.params.id), ctx.request.input('type')),
      'تم تغيير النوع'
    )
  }

  async code(ctx: HttpContext) {
    return mutate(
      ctx,
      () =>
        service().setCode(
          actorId(ctx),
          positiveId(ctx.params.id),
          ctx.request.input('code') ?? null
        ),
      'تم حفظ الرمز'
    )
  }

  async move(ctx: HttpContext) {
    return mutate(
      ctx,
      () =>
        service().move(
          actorId(ctx),
          positiveId(ctx.params.id),
          optionalId(ctx.request.input('parentId'))
        ),
      'تم نقل الوحدة'
    )
  }

  async destroy(ctx: HttpContext) {
    return mutate(
      ctx,
      () => service().delete(actorId(ctx), positiveId(ctx.params.id)),
      'تم حذف الوحدة'
    )
  }
}
