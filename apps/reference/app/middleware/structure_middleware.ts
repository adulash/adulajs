import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import db from '@adonisjs/lucid/services/db'
import { OrgUnitsAdmin } from 'adula'
import { adula } from '#services/adula'
import { refuseTwoFactorRequired, twoFactorRequirementUnmet } from '#services/two_factor'

/**
 * The structure screen (ADR 057 §5) opens to anyone holding a `core.org_units` action, not
 * only the administrator. Every write checks the rule again inside the tree lock; an
 * administrator still enrols a second factor first when the system requires it.
 */
export default class StructureMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const user = ctx.auth.getUserOrFail()
    const rights = await new OrgUnitsAdmin(
      db.connection().getWriteClient(),
      adula().registry
    ).rights(user.id)
    if (!rights.any()) {
      if (ctx.request.accepts(['html', 'json']) === 'json')
        return ctx.response.forbidden({
          error: { code: 'E_FORBIDDEN', message: 'لا تملك صلاحية على الهيكل التنظيمي' },
        })
      ctx.response.status(403)
      return ctx.response.send(await ctx.inertia.render('admin/forbidden', {}))
    }
    // The owner's decision 2b (ADR 057 §5): a deployment-wide structural grant changes the
    // whole tree below the root level, so it requires the second factor like an administrator.
    if (
      await twoFactorRequirementUnmet(user.id, {
        administrator: rights.administrator || rights.deploymentWide(),
      })
    )
      return refuseTwoFactorRequired(ctx, {
        message: 'فعّل التحقق بخطوتين لحسابك قبل استخدام لوحة الإدارة.',
      })
    return next()
  }
}
