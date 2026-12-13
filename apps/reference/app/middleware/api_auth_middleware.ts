import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { isAdministrator } from '#middleware/admin_middleware'
import { refuseTwoFactorRequired, twoFactorRequirementUnmet } from '#services/two_factor'
import { canSignIn } from 'adula'

/**
 * Authenticates /api/v1 requests with a personal bearer token only. Disabled
 * users are refused, and read-only tokens may only issue GET/HEAD requests.
 * API tokens belong to administrators (owner decision, 2.3.0): a token whose owner is
 * not an administrator today, minted earlier or before a role change, is refused here.
 * The row stays: the user's administration page lists it and revokes it.
 */
export default class ApiAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const user = await ctx.auth.authenticateUsing(['api'])
    if (user.disabledAt)
      return ctx.response.unauthorized({
        error: { code: 'E_ACCOUNT_DISABLED', message: 'هذا الحساب معطّل' },
      })
    if (!canSignIn(user))
      return ctx.response.unauthorized({
        error: { code: 'E_SIGN_IN_DISABLED', message: 'الدخول غير مفعّل لهذا الحساب' },
      })
    if (!(await isAdministrator(user.id)))
      return ctx.response.forbidden({
        error: { code: 'E_TOKEN_ADMIN_ONLY', message: 'رموز API لمدير النظام فقط' },
      })
    const token = ctx.auth.use('api').user?.currentAccessToken
    const write = !['GET', 'HEAD'].includes(ctx.request.method())
    if (!token || (write ? token.denies('write') : token.denies('read')))
      return ctx.response.forbidden({
        error: { code: 'E_TOKEN_SCOPE', message: 'صلاحية الرمز لا تسمح بهذا الطلب' },
      })
    // A token minted before the requirement (or before a reset) carries no administrator
    // power until its owner enrols.
    if (await twoFactorRequirementUnmet(user.id))
      return refuseTwoFactorRequired(ctx, {
        json: true,
        message: 'فعّل التحقق بخطوتين لحسابك قبل استخدام رموز الوصول.',
      })
    // API responses are always JSON, whatever Accept header the client sends.
    ctx.request.request.headers.accept = 'application/json'
    return next()
  }
}
