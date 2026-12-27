import vine, { SimpleMessagesProvider } from '@vinejs/vine'

const ids = () => vine.array(vine.number({ strict: true }).withoutDecimals().positive()).nullable()

/**
 * POST /resources/:resource/views, the audience of a shared view (#147, ADR 065). Only the
 * shape is checked here; SavedViews.save checks every id against the author's options.
 * A missing `audience` stays undefined (keep the stored audience), null clears it. Unknown
 * keys pass through so the service refuses them with E_VIEW_AUDIENCE.
 */
export const savedViewAudienceValidator = vine.create({
  audience: vine
    .object({ roles: ids().optional(), units: ids().optional() })
    .allowUnknownProperties()
    .nullable()
    .optional(),
})
savedViewAudienceValidator.messagesProvider = new SimpleMessagesProvider({
  object: 'جمهور العرض غير صالح',
  array: 'أرسل قائمة بأرقام الأدوار أو الوحدات',
  number: 'أرسل أرقامًا صحيحة للأدوار والوحدات',
  withoutDecimals: 'أرسل أرقامًا صحيحة للأدوار والوحدات',
  positive: 'أرسل أرقامًا صحيحة للأدوار والوحدات',
})
