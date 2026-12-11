import type { HttpContext } from '@adonisjs/core/http'
import { AdulaError, buildAbility } from 'adula'
import { adula, requestActor } from '#services/adula'

/**
 * «مواعيد المراجعة», the designed page of the suppliers application (#217): the latest
 * evaluations with their next review. Declared in `pages` of the suppliers module, so it is
 * the application's first tab; the evaluations list itself is `nav: false`. The records are
 * read through ResourceService.list, so the page shows only evaluations the viewer may see
 * and refuses a viewer without `view` on them.
 */
export default class SupplierReviewsController {
  async index(ctx: HttpContext) {
    const actor = await requestActor(ctx)
    const runtime = adula()
    try {
      const result = await runtime.resources.list('supplier_evaluations', actor, {
        sort: 'evaluatedOn',
        direction: 'desc',
        limit: 50,
      })
      const ability = buildAbility(actor.rules, runtime.registry.all())
      return ctx.inertia.render('suppliers/reviews', {
        result,
        canCreate: ability.can('create', 'supplier_evaluations'),
      })
    } catch (error) {
      if (error instanceof AdulaError)
        return ctx.response
          .status(error.status)
          .send({ error: { code: error.code, message: error.message } })
      throw error
    }
  }
}
