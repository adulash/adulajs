import type { HttpContext } from '@adonisjs/core/http'
import { AdulaError, OrgUnitsAdmin } from 'adula'
import { adula, requestActor } from '#services/adula'
import { localizeResource, requestLanguage } from '#services/languages'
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

  /**
   * The unit page (ADR 057 §2): the unit's own facts (name, type, code, parent) and one tab
   * per unit profile the reader may view; a missing profile offers «إنشاء الملف» to those who
   * may create it.
   */
  async show(ctx: HttpContext) {
    const id = positiveId(ctx.params.id)
    const units = await service().tree()
    const unit = units.find((node) => node.id === id)
    if (!unit) throw new AdulaError(404, 'E_NOT_FOUND', 'الوحدة غير موجودة')
    const parent = units.find((node) => node.id === unit.parentId) ?? null
    const types = service().types() ?? null
    const actor = await requestActor(ctx)
    const language = requestLanguage(ctx)
    const runtime = adula()
    const entries = await runtime.resources.orgUnitProfiles(id, actor)
    const profiles = entries.map((entry) => {
      const description = localizeResource(
        runtime.resources.describe(entry.resource, actor),
        language
      )
      return {
        resource: entry.resource,
        label: description.label,
        recordLabel: description.recordLabel,
        fields: description.fields.filter((field) => description.show.includes(field.key)),
        profile: entry.profile
          ? {
              data: entry.profile.data,
              related: entry.profile.related,
              canUpdate: entry.profile.permissions.update === true,
            }
          : null,
        canCreate: entry.canCreate,
      }
    })
    const props = {
      unit,
      parent: parent ? { id: parent.id, name: parent.name } : null,
      typeLabel: types?.find((type) => type.key === unit.type)?.label ?? unit.type,
      profiles,
    }
    if (wantsJson(ctx)) return props
    return ctx.inertia.render('admin/org_units/show', props)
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
