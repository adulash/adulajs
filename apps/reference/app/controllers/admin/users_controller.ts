import type { HttpContext } from '@adonisjs/core/http'
import {
  AdulaError,
  OrgUnitsAdmin,
  RolesAdmin,
  UserAvatars,
  UsersAdmin,
  avatarUrl,
  logActivity,
} from 'adula'
import User from '#models/user'
import { adula, requestActor } from '#services/adula'
import { profileTabs } from '#services/profiles'
import { endSession, recordSession, revokeUserSessions } from '#services/sessions'
import { listUserTokens, revokeUserTokens } from '#services/access_tokens'
import { isAdministrator } from '#middleware/admin_middleware'
import { twoFactor, twoFactorStatus } from '#services/two_factor'
import {
  activeImpersonation,
  beginImpersonation,
  endImpersonation,
  hasImpersonationMarker,
  IMPERSONATION_REASON,
  logImpersonationEnd,
  impersonationReason,
} from '#services/impersonation'
import { requestContext } from '#services/auth_activity'
import { providerStatuses } from '#services/social_accounts'
import { signupEnabled } from '#services/signup'
import { actorId, knex, mutate, optionalId, positiveId, text, wantsJson } from './support.js'

const service = () => new UsersAdmin(knex())
const RESOURCE = 'core.users'

/**
 * ADR 058 §6: a person stored without an e-mail cannot be matched to a provider identity, so
 * while single sign-on can create accounts their first sign-in there makes a second user. True
 * when signup is open, at least one provider is offered (configured and not switched off) and
 * at least one person has no e-mail.
 */
async function ssoMayDuplicatePersons() {
  if (!(await signupEnabled())) return false
  const providers = await providerStatuses()
  if (!providers.some((provider) => provider.enabled)) return false
  const person = await knex()('users')
    .where((query) => query.whereNull('email').orWhere('email', ''))
    .first('id')
  return Boolean(person)
}

/** The viewed user's versioned picture URL, or null so the page shows initials. */
async function viewedAvatarUrl(userId: number) {
  const avatar = await new UserAvatars(knex()).find(userId)
  return avatar ? avatarUrl(userId, avatar.version) : null
}

export default class UsersController {
  async index(ctx: HttpContext) {
    // `q` is the documented search parameter of administration lists; `search` stays an alias.
    const search = text(ctx.request.input('q')) ?? text(ctx.request.input('search')) ?? ''
    const users = await service().list({
      search,
      cursor: optionalId(ctx.request.input('cursor')) ?? undefined,
      limit: ctx.request.input('limit'),
    })
    if (wantsJson(ctx)) return users
    const canCreatePerson = await service().canCreatePerson(actorId(ctx))
    const ssoPersonWarning = await ssoMayDuplicatePersons()
    return ctx.inertia.render('admin/users/index', {
      users,
      search,
      canCreatePerson,
      ssoPersonWarning,
    })
  }

  /**
   * Adds a person without sign-in (ADR 058 §2), then opens their page to assign units and
   * roles. Errors return to the dialog it was posted from.
   */
  async store(ctx: HttpContext) {
    try {
      const id = await service().createPerson(actorId(ctx), {
        fullName: ctx.request.input('fullName'),
        email: ctx.request.input('email'),
      })
      if (wantsJson(ctx)) return ctx.response.status(201).send({ data: { id } })
      ctx.session.flash(
        'success',
        'تمت إضافة الشخص. أسند إليه الوحدات والأدوار، ثم ادعه للدخول إن لزم.'
      )
      return ctx.response.redirect(`/admin/users/${id}`)
    } catch (error) {
      if (wantsJson(ctx) || !(error instanceof AdulaError)) throw error
      ctx.session.flash('inputErrorsBag', { form: error.message })
      return ctx.response.redirect().back()
    }
  }

  /**
   * Stops a person's sign-in and keeps them in units, roles and records (ADR 058 §5): their
   * sessions and API tokens end with it, as when access is revoked.
   */
  async stopSignIn(ctx: HttpContext) {
    const id = positiveId(ctx.params.id)
    const admin = actorId(ctx)
    return mutate(
      ctx,
      async () => {
        await service().stopSignIn(admin, id)
        const sessions = await revokeUserSessions(id, admin)
        const tokens = await revokeUserTokens(id)
        return { sessions, tokens }
      },
      'تم إيقاف دخول الشخص وإنهاء جلساته؛ بقيت وحداته وأدواره'
    )
  }

  async show(ctx: HttpContext) {
    const user = await service().get(positiveId(ctx.params.id))
    const roles = await new RolesAdmin(knex(), adula().registry).list()
    const orgUnits = await new OrgUnitsAdmin(knex(), adula().registry).tree()
    // Metadata only: token secrets are hashed and never leave the server.
    const tokens = await listUserTokens(await User.findOrFail(user.id))
    // Status only: the secret and recovery codes never leave the server.
    const { enabled, enabledAt, recoveryRemaining } = await twoFactorStatus(user.id)
    // Roles granting full administration get their own confirmation on the page. Any
    // `manage all` grant counts, conditioned or not, so the stronger prompt errs on the safe side.
    const privileged = await knex()('role_rules')
      .distinct('role_id')
      .where({ subject: 'all', action: 'manage', inverted: false })
    const privilegedRoleIds = privileged.map((row) => Number(row.role_id))
    // The person's profiles in each application (ADR 058 §7), one tab per readable profile.
    const profiles = await profileTabs(
      ctx,
      await adula().resources.personProfiles(user.id, await requestActor(ctx))
    )
    const detail = {
      roles,
      orgUnits,
      profiles,
      tokens,
      twoFactor: { enabled, enabledAt, recoveryRemaining },
      privilegedRoleIds,
      // The viewed user's profile picture (ADR 050), versioned; null shows the initials.
      avatarUrl: await viewedAvatarUrl(user.id),
    }
    // The JSON body keeps `user`; the page receives the viewed account as `target` so it
    // never replaces the signed-in account the shell reads.
    if (wantsJson(ctx)) return { user, ...detail }
    return ctx.inertia.render('admin/users/show', { target: user, ...detail })
  }

  async assignRole(ctx: HttpContext) {
    const id = positiveId(ctx.params.id)
    return mutate(
      ctx,
      () =>
        service().assignRole(
          actorId(ctx),
          id,
          positiveId(ctx.request.input('roleId'), 'الدور غير موجود'),
          optionalId(ctx.request.input('orgUnitId'))
        ),
      'تم إسناد الدور'
    )
  }

  async removeRole(ctx: HttpContext) {
    return mutate(
      ctx,
      () =>
        service().removeRole(
          actorId(ctx),
          positiveId(ctx.params.id),
          positiveId(ctx.params.assignment)
        ),
      'تمت إزالة الدور'
    )
  }

  async assignOrgUnit(ctx: HttpContext) {
    return mutate(
      ctx,
      () =>
        service().assignOrgUnit(
          actorId(ctx),
          positiveId(ctx.params.id),
          positiveId(ctx.request.input('orgUnitId'), 'الوحدة التنظيمية غير موجودة')
        ),
      'تمت إضافة المستخدم إلى الوحدة'
    )
  }

  async removeOrgUnit(ctx: HttpContext) {
    return mutate(
      ctx,
      () =>
        service().removeOrgUnit(
          actorId(ctx),
          positiveId(ctx.params.id),
          positiveId(ctx.params.orgUnit)
        ),
      'تمت إزالة العضوية'
    )
  }

  async disable(ctx: HttpContext) {
    return mutate(
      ctx,
      () => service().disable(actorId(ctx), positiveId(ctx.params.id)),
      'تم تعطيل الحساب'
    )
  }

  async enable(ctx: HttpContext) {
    return mutate(
      ctx,
      () => service().enable(actorId(ctx), positiveId(ctx.params.id)),
      'تم تفعيل الحساب'
    )
  }

  async revokeSessions(ctx: HttpContext) {
    const id = positiveId(ctx.params.id)
    const admin = actorId(ctx)
    return mutate(
      ctx,
      async () => {
        await service().get(id)
        const count = await revokeUserSessions(id, admin, {
          except: id === admin ? ctx.session.sessionId : undefined,
        })
        // Revoking access also ends the user's API tokens, which outlive any session.
        const tokens = await revokeUserTokens(id)
        await logActivity(knex(), {
          resource: RESOURCE,
          recordId: id,
          actorId: admin,
          action: 'revoke_sessions',
          changes: { count, tokens },
        })
        return { count, tokens }
      },
      'تم إنهاء جلسات المستخدم ورموز الوصول'
    )
  }

  async revokeTokens(ctx: HttpContext) {
    const id = positiveId(ctx.params.id)
    const admin = actorId(ctx)
    return mutate(
      ctx,
      async () => {
        await service().get(id)
        const count = await revokeUserTokens(id)
        await logActivity(knex(), {
          resource: RESOURCE,
          recordId: id,
          actorId: admin,
          action: 'revoke_tokens',
          changes: { count },
        })
        return { count }
      },
      'تم إلغاء رموز الوصول'
    )
  }

  /**
   * Removes a user's authenticator and recovery codes (a lost device) and ends every
   * session and API token, so the next sign-in starts from the password. Administrators
   * reset their own second factor through self-service instead.
   */
  async resetTwoFactor(ctx: HttpContext) {
    const id = positiveId(ctx.params.id)
    const admin = actorId(ctx)
    return mutate(
      ctx,
      async () => {
        if (id === admin)
          throw new AdulaError(
            409,
            'E_SELF_TWO_FACTOR_RESET',
            'لا يمكنك إعادة ضبط التحقق بخطوتين لحسابك؛ استخدم صفحة الملف الشخصي'
          )
        await service().get(id)
        const twoFactorService = await twoFactor()
        const { removed, recoveryCodes } = await twoFactorService.reset(id)
        const sessions = await revokeUserSessions(id, admin)
        const tokens = await revokeUserTokens(id)
        await logActivity(knex(), {
          resource: RESOURCE,
          recordId: id,
          actorId: admin,
          action: 'two_factor_reset',
          changes: { removed, recoveryCodes, sessions, tokens },
        })
        return { removed, sessions, tokens }
      },
      'تمت إعادة ضبط التحقق بخطوتين وإنهاء جلسات المستخدم ورموز الوصول'
    )
  }

  /** The administrator keeps their identity in the session so the target user cannot inherit it. */
  async impersonate(ctx: HttpContext) {
    const id = positiveId(ctx.params.id)
    const admin = actorId(ctx)
    return mutate(
      ctx,
      async () => {
        if (id === admin) throw new AdulaError(422, 'E_SELF_IMPERSONATE', 'لا يمكنك انتحال حسابك')
        if (hasImpersonationMarker(ctx.session))
          throw new AdulaError(422, 'E_ALREADY_IMPERSONATING', 'أنهِ الانتحال الحالي أولاً')
        const target = await service().get(id)
        if (target.disabledAt)
          throw new AdulaError(422, 'E_USER_DISABLED', 'لا يمكن انتحال حساب معطّل')
        // Nothing of theirs to see, and it must not become a way to act as them (ADR 058).
        if (target.signIn !== 'enabled')
          throw new AdulaError(422, 'E_USER_NO_SIGN_IN', 'لا يمكن انتحال شخص لا يملك الدخول')
        // Acting as another administrator would hide one administrator behind another.
        if (await isAdministrator(id))
          throw new AdulaError(403, 'E_IMPERSONATE_ADMIN', 'لا يمكن انتحال حساب مسؤول آخر')
        // Checked after the refusals above so their codes stay informative.
        const reason = impersonationReason(ctx.request.input('reason'))
        if (!reason)
          throw new AdulaError(
            422,
            'E_IMPERSONATION_REASON',
            `اكتب سبب انتحال الحساب (من ${IMPERSONATION_REASON.min} إلى ${IMPERSONATION_REASON.max} حرف)`
          )
        const user = await User.findOrFail(id)
        // Who acted as whom, why and from where; the end row records how long it lasted.
        const { ip, userAgent } = requestContext(ctx)
        await logActivity(knex(), {
          resource: RESOURCE,
          recordId: id,
          actorId: admin,
          action: 'impersonate',
          changes: { reason, ip, userAgent },
        })
        const start = await knex()('activities')
          .where({ resource: RESOURCE, record_id: id, actor_id: admin, action: 'impersonate' })
          .orderBy('id', 'desc')
          .first('id')
        // Login regenerates the session id; the administrator's row is closed and
        // the impersonation session gets its own row.
        const previous = ctx.session.sessionId
        await ctx.auth.use('web').login(user)
        beginImpersonation(ctx.session, admin, id, start ? Number(start.id) : undefined)
        await endSession(previous)
        await recordSession(ctx, id)
        return { id }
      },
      'أنت الآن تتصفح باسم المستخدم',
      '/'
    )
  }

  async stopImpersonation(ctx: HttpContext) {
    const current = actorId(ctx)
    return mutate(
      ctx,
      async () => {
        // Only the impersonated user's own session may return to the administrator.
        const impersonation = activeImpersonation(ctx)
        if (!impersonation) throw new AdulaError(422, 'E_NOT_IMPERSONATING', 'لا يوجد انتحال نشط')
        const impersonator = impersonation.adminId
        endImpersonation(ctx.session)
        const previous = ctx.session.sessionId
        const original = await User.find(impersonator)
        const state = original ? await service().get(impersonator) : null
        // A disabled administrator does not get a session back. A demoted one returns
        // to their own account, which no longer carries administration rights.
        if (!original || state?.signIn !== 'enabled') {
          await ctx.auth.use('web').logout()
          await endSession(previous)
          if (original) await logImpersonationEnd(impersonation, 'revoked')
          throw new AdulaError(403, 'E_IMPERSONATOR_REVOKED', 'لم يعد حساب المدير متاحاً')
        }
        await ctx.auth.use('web').login(original)
        await endSession(previous)
        await recordSession(ctx, impersonator)
        await logImpersonationEnd(impersonation, 'stop')
        return { id: impersonator }
      },
      'عدت إلى حسابك',
      `/admin/users/${current}`
    )
  }
}
