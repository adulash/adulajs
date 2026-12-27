import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { errors as vineErrors } from '@vinejs/vine'
import { AdulaError, type Actor as AdulaActor } from 'adula'
import { adula, requestActor } from '#services/adula'
import { savedViewAudienceValidator } from '#validators/saved_view'

/** Saved views are per-actor list presets; AdulaJS validates every query key. */
export default class SavedViewsController {
  async store(ctx: HttpContext) {
    return this.#run(ctx, async (actor, resource) => {
      const { audience } = await this.#audience(ctx)
      return {
        data: await adula().savedViews.save(resource, actor, {
          name: ctx.request.input('name'),
          query: ctx.request.input('query'),
          shared: ctx.request.input('shared') === true,
          // Undefined keeps a shared view's stored audience; null or empty lists clear it.
          audience,
        }),
      }
    })
  }

  /**
   * The roles and units the actor may name in a shared view's audience (#147, ADR 065 §4),
   * labelled for the pickers: each unit carries the names from its root down to itself.
   */
  async audience(ctx: HttpContext) {
    return this.#run(ctx, async (actor, resource) => {
      const options = await adula().savedViews.audienceOptions(resource, actor)
      const ids = options.units.map((unit) => unit.id)
      const knex = db.connection().getWriteClient()
      const paths = ids.length
        ? await knex('org_units as u')
            .whereIn('u.id', ids)
            .select(
              'u.id',
              knex.raw(
                "(SELECT string_agg(a.name, ' / ' ORDER BY nlevel(a.path)) FROM org_units a WHERE a.path @> u.path) AS path"
              )
            )
        : []
      const pathOf = new Map(paths.map((row) => [Number(row.id), String(row.path)]))
      return {
        data: {
          roles: options.roles,
          units: options.units.map((unit) => ({ ...unit, path: pathOf.get(unit.id) ?? unit.name })),
        },
      }
    })
  }

  async destroy(ctx: HttpContext) {
    return this.#run(ctx, async (actor, resource) => {
      const id = Number(ctx.params.id)
      if (!Number.isSafeInteger(id) || id <= 0)
        throw new AdulaError(404, 'E_VIEW_NOT_FOUND', 'العرض المحفوظ غير موجود')
      await adula().savedViews.remove(resource, actor, id)
      return { data: { id } }
    })
  }

  /** The audience's shape; a malformed one answers as the service does, 422 E_VIEW_AUDIENCE. */
  async #audience(ctx: HttpContext) {
    try {
      return await savedViewAudienceValidator.validate({ audience: ctx.request.input('audience') })
    } catch (error) {
      if (error instanceof vineErrors.E_VALIDATION_ERROR)
        throw new AdulaError(
          422,
          'E_VIEW_AUDIENCE',
          (error.messages as { message: string }[])[0]?.message ?? 'جمهور العرض غير صالح'
        )
      throw error
    }
  }

  async #run(ctx: HttpContext, action: (actor: AdulaActor, resource: string) => Promise<unknown>) {
    try {
      const actor = await requestActor(ctx)
      return await action(actor, ctx.params.resource)
    } catch (error) {
      if (error instanceof AdulaError)
        return ctx.response
          .status(error.status)
          .send({ error: { code: error.code, message: error.message } })
      throw error
    }
  }
}
