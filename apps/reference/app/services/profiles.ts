import type { HttpContext } from '@adonisjs/core/http'
import type { ResourceService } from 'adula'
import { adula, requestActor } from '#services/adula'
import { localizeResource, requestLanguage } from '#services/languages'

/**
 * Profile entries (ADR 057 §2, ADR 058 §7) as the profile tabs show them: the profile
 * resource's label and shown fields in the reader's language, the record, and whether the
 * reader may edit it or create a missing one.
 */
export async function profileTabs(
  ctx: HttpContext,
  entries: Awaited<ReturnType<ResourceService['personProfiles' | 'orgUnitProfiles']>>
) {
  const actor = await requestActor(ctx)
  const language = requestLanguage(ctx)
  const runtime = adula()
  return entries.map((entry) => {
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
}
