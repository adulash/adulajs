import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import * as adula from '../index.js'
import { CAPABILITY_SERVICES, FIELD_TYPES, capabilityCatalog } from '../index.js'
import { registry } from './helpers.js'

/**
 * Public exports that are not services an application designs with, each with the reason.
 * A new export is either a catalog service (SERVICES in src/commands/capabilities.ts) or is
 * added here deliberately (#216).
 */
const NOT_CATALOG_SERVICES: Record<string, string[]> = {
  'Constants and limits of a catalog service': [
    'ACTOR_ID',
    'ROLE_UNIT',
    'ADULA_VERSION',
    'ALL_SUBJECT_LABEL',
    'APPEARANCE_LOGO_OWNER',
    'APPEARANCE_SETTING_KEY',
    'APPEARANCE_TEXT_LIMITS',
    'ASSISTANT_LIMITS',
    'AVATAR_LIMITS',
    'BACKUP_ARCHIVE_EXTENSION',
    'BACKUP_ARCHIVE_FILES',
    'BACKUP_FAILURE_MESSAGES',
    'BACKUP_MAX_AGE_MS',
    'BASE_LANGUAGE',
    'BASE_LOGO_RECORD',
    'BULK_ID_LIMIT',
    'CAPABILITY_SERVICES',
    'CHANNEL_KIND_LABELS',
    'CHANNEL_MAX_ATTEMPTS',
    'DEFAULT_ATTACHMENT_EXTENSIONS',
    'DEFAULT_PRINT_TEMPLATE',
    'DEFAULT_TEMPLATES',
    'DEFAULT_UI_PREFERENCES',
    'DOMAIN_MODEL_PATH',
    'EXPORT_ROW_LIMIT',
    'FIELD_TYPES',
    'HEARTBEAT_MAX_AGE_MS',
    'HTTP_CHANNEL_KINDS',
    'HTTP_CHANNEL_SETTING_KEY',
    'IMPORT_ROW_LIMIT',
    'INBOUND_BODY_LIMIT',
    'INBOUND_RETENTION_DAYS',
    'IN_APP_CHANNEL',
    'LOGO_LIMITS',
    'MAIL_CHANNEL',
    'MAIL_SETTINGS_KEY',
    'MAIL_TEST_KEY',
    'MULTIPLE_ATTACHMENT_LIMIT',
    'MULTIPLE_ATTACHMENT_MAX',
    'PENDING_UPLOAD_LIMIT',
    'PREFERENCE_MAX_BYTES',
    'PREFERENCE_PREFIX',
    'PRINT_HELPERS',
    'PRINT_LINE_LIMIT',
    'PRINT_LOGO_LIMIT',
    'PRINT_ORIENTATIONS',
    'PRINT_PAPERS',
    'PROTECTED_SETTING_KEYS',
    'RECOVERY_CODE_COUNT',
    'RESOURCE_READ_SCHEMA',
    'RESOURCE_WRITE_SCHEMA',
    'SETTING_SCOPES',
    'STRUCTURE_ACTIONS',
    'STRUCTURE_SUBJECT',
    'SYNC_DEFAULT_TIMEOUT_MS',
    'TWO_FACTOR_DIGITS',
    'TWO_FACTOR_PERIOD',
    'TWO_FACTOR_UNREADABLE',
    'TWO_FACTOR_WINDOW',
    'UI_PREFERENCES_KEY',
    'UNBOUND_UPLOAD_TTL_MS',
    'UPLOAD_GRANT_MAX_TTL_MS',
    'WCAG_AA',
    'WEBHOOK_MAX_ATTEMPTS',
    'WORKFLOW_STEPS',
    'XLSX_LIMITS',
    'XLSX_MIME_TYPE',
  ],
  'Error classes thrown by catalog services': [
    'AdulaError',
    'AssistantError',
    'BackupArchiveError',
    'BackupProviderError',
    'ChannelDeliveryError',
    'FieldValueError',
    'OutboundResponseTooLargeError',
    'SyncJobError',
    'databaseError',
  ],
  'Schema builders of the shipped migrations and adula:resource:migration': [
    'alterResourceTable',
    'createAssignmentsSchema',
    'createAttachmentsSchema',
    'createChannelConfirmationsSchema',
    'createCollaborationSchema',
    'createCoreSchema',
    'createImportLeasesSchema',
    'createImportModesSchema',
    'createImportsSchema',
    'createInboundWebhooksSchema',
    'createManagedAssignmentsSchema',
    'createMessagingSchema',
    'createNotificationChannelsSchema',
    'createNotificationTargetsSchema',
    'createPrintTemplatesSchema',
    'createResourceTable',
    'createRoleKeysSchema',
    'createSavedViewsSchema',
    'createSyncJobsSchema',
    'createTwoFactorSchema',
    'createUploadGrantsSchema',
    'createWebhooksSchema',
    'createWorkflowDelegationSlaSchema',
    'createWorkflowSchema',
    'describeDrift',
    'fieldColumnType',
    'resourceAddition',
    'resourceSchema',
    'schemaDrift',
  ],
  'Wiring done by the provider, adula:install and the generated application': [
    'AdonisJobs',
    'CatalogMessagesProvider',
    'administratorExists',
    'capabilityCatalog',
    'configure',
    'grantInstallAdministrator',
    'installCatalogMessages',
    'resolveInstallAdministrator',
    'seedModules',
    'withAdulaDatabase',
  ],
  'Interface languages (docs/languages.md), not application design': [
    'arabicMessages',
    'clientMessages',
    'currentLanguage',
    'enabledLanguages',
    'englishMessages',
    'labelText',
    'languageDirection',
    'localizeText',
    'messageKeyOf',
    'registerLanguage',
    'registeredLanguages',
    'resolveLanguage',
    'runWithLanguage',
    'translate',
  ],
  'Doctor checks run by adula:doctor': [
    'assessDomainModel',
    'diagnoseAttachments',
    'diagnoseDomainModel',
    'diagnoseModuleBoundaries',
    'diagnoseModulePages',
  ],
  'Helpers that catalog services call or the generated pages and controllers use': [
    'StructureRights',
    'apiClientDeclarations',
    'applyVisibility',
    'assessBackup',
    'attachmentHeaders',
    'attachmentLimit',
    'attachmentPolicy',
    'attachmentPreview',
    'attachmentUrl',
    'authorizationSql',
    'avatarHeaders',
    'avatarUrl',
    'avatarUrlFor',
    'avatarVersionColumn',
    'backupStale',
    'canQueryField',
    'canRecord',
    'canonicalDecimal',
    'checkPrimaryColor',
    'claimAttachment',
    'classifyMailFailure',
    'codeTemplateVersion',
    'columnName',
    'conditionSql',
    'contrast',
    'createChatClient',
    'createOpenStream',
    'createOutboundPoster',
    'createOutboundRequester',
    'createSealStream',
    'dateIn',
    'decimalShape',
    'definitionSchema',
    'definitionValidator',
    'derivePrimaryTheme',
    'detectLogoType',
    'findAttachment',
    'forgetUpload',
    'formatSequence',
    'googleDriveProvider',
    'grantUpload',
    'guardFormula',
    'guardXlsx',
    'heartbeat',
    'imageDataUri',
    'importCell',
    'inOrgScope',
    'inboundEventName',
    'isAttachmentId',
    'isBackupStale',
    'isBlockedAddress',
    'isMultipleAttachment',
    'isPreferenceSetting',
    'isProtectedSetting',
    'isRelativeDiskPath',
    'isSealedSetting',
    'isVisible',
    'joinTable',
    'loadAttachments',
    'logoHeaders',
    'nextStep',
    'normalizeColor',
    'normalizeRecoveryCode',
    'notificationLinkHref',
    'oneDriveProvider',
    'openBackupArchive',
    'outboundErrorCategory',
    'parseBackupKey',
    'parseResourceToolArgs',
    'parseSettingValue',
    'parseTemplate',
    'pendingUploadCount',
    'phoneAddress',
    'prepareAvatarImage',
    'prepareLogoImage',
    'printableGroups',
    'pruneUploadGrants',
    'readXlsxTable',
    'redeemUploadGrant',
    'registerUpload',
    'releaseAttachment',
    'renderTemplate',
    'renderTemplateDocument',
    'resolveActorConditions',
    'resourceToolError',
    'resourceValidator',
    'runResourceTool',
    'sanitizePrintHtml',
    'sealBackupArchive',
    'selectedFields',
    'slaState',
    'staleUploads',
    'structureRights',
    'summarizeAttachment',
    'syncErrorCategory',
    'uiPreferences',
    'validateUiPreferences',
    'writableInput',
  ],
}

test.group('Capability catalog', () => {
  test('every listed service is a real public export', ({ assert }) => {
    for (const names of Object.values(CAPABILITY_SERVICES))
      for (const name of names) assert.property(adula, name, `${name} is not exported`)
  })

  test('every public export is a catalog service or a listed exception', ({ assert }) => {
    // Only the services list or an explicit exception counts; a name merely quoted in the
    // catalog prose is not a listed service.
    const services = new Set(Object.values(CAPABILITY_SERVICES).flat())
    const excepted = new Set(Object.values(NOT_CATALOG_SERVICES).flat())
    const missing = Object.keys(adula).filter((name) => !services.has(name) && !excepted.has(name))
    assert.deepEqual(
      missing,
      [],
      'Add each new public service to SERVICES in src/commands/capabilities.ts, or to NOT_CATALOG_SERVICES with a reason'
    )
    // The exception list stays honest: no stale name and no service listed twice.
    for (const name of excepted) {
      assert.property(adula, name, `${name} is excepted but no longer exported`)
      assert.isFalse(services.has(name), `${name} is both a catalog service and an exception`)
    }
  })

  test('the catalog describes role assignment per organization unit', ({ assert }) => {
    const catalog = capabilityCatalog()
    assert.include(catalog, 'Role assignment:')
    assert.include(catalog, '`user_roles.org_unit_id`')
    assert.include(catalog, 'only to scoped records of that unit and its descendants')
    assert.include(catalog, '`OrgUnitsAdmin`')
  })

  test('field types match the schema generator', async ({ assert }) => {
    const schema = await readFile(new URL('../src/database/schema.ts', import.meta.url), 'utf8')
    for (const type of Object.keys(FIELD_TYPES).filter(
      (key) => !['string', 'hasMany', 'lookup'].includes(key)
    ))
      assert.include(schema, `case '${type}'`, `${type} has no storage mapping`)
  })

  test('every field type and field option of the definition is in the catalog', async ({
    assert,
  }) => {
    const types = await readFile(new URL('../src/resource/types.ts', import.meta.url), 'utf8')
    const field = types.slice(
      types.indexOf('export type Field = {'),
      types.indexOf('export type Resource = {')
    )
    const declared = [...field.matchAll(/type: ((?:'[A-Za-z]+'(?: \| )?)+)/g)].flatMap((match) =>
      [...match[1].matchAll(/'([A-Za-z]+)'/g)].map((name) => name[1])
    )
    assert.isAbove(declared.length, 20)
    for (const type of declared) assert.property(FIELD_TYPES, type, `${type} is not in FIELD_TYPES`)
    const catalog = capabilityCatalog()
    for (const option of [
      'default',
      'visibleWhen',
      'min / max',
      'pattern',
      'format',
      'precision / scale',
      'options',
      'resource / table',
    ])
      assert.include(catalog, option)
    assert.include(catalog, 'unique (composite combinations')
  })

  test('lists the project registry, its workflows and the commands', ({ assert }) => {
    const catalog = capabilityCatalog({ registry, commands: ['adula:resource — Generate'] })
    assert.include(catalog, '### orders')
    assert.include(catalog, '`orders` (الطلبات; scoped, submittable)')
    assert.include(catalog, 'customerId:belongsTo→customers')
    assert.include(catalog, '- `adula:resource — Generate`')
    assert.include(catalog, 'Outside AdulaJS')
  })

  test('the shipped catalog is regenerated from the code', async ({ assert }) => {
    const shipped = await readFile(new URL('../agent/capabilities.md', import.meta.url), 'utf8')
    assert.equal(shipped, capabilityCatalog(), 'Run: pnpm --filter adula capabilities')
  })
})
