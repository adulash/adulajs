import type { ResourceRegistry } from '../resource/registry.js'
import { ADULA_VERSION } from '../version.js'
import { WORKFLOW_NAME_RULE } from '../workflows/define_workflow.js'
import { ACTOR_ID } from '../auth/conditions.js'

/** Field kinds accepted by defineResource, with their storage. */
export const FIELD_TYPES: Record<string, string> = {
  string: 'varchar(255); min/max length, pattern, format email/url/phone',
  text: 'text; min/max length, pattern',
  integer: 'integer; min/max',
  money: 'bigint minor units, decimal string in JSON; min/max in minor units',
  decimal: 'numeric(precision 18, scale 2 by default); canonical decimal string ("12.50"); min/max',
  percent: 'numeric(precision 7, scale 2 by default); 12.5 means 12.5 %; min/max',
  email: 'varchar(254), trimmed and lower-cased',
  phone: 'varchar(32), stored as +?digits (7 to 15 digits)',
  url: 'varchar(2048), absolute http(s) URLs only',
  enum: 'varchar; one of options [{ value, label }]',
  multiSelect: 'jsonb array of option values in options order; min/max count; filter contains',
  manyToMany: 'join table <owner>_<key> (or table), array of target ids; targets must be viewable',
  boolean: 'boolean',
  date: 'date (YYYY-MM-DD)',
  datetime: 'timestamptz',
  json: 'jsonb',
  attachment:
    'attachments row id; per-file accept/maxSize; multiple: true (max, default 10) stores an ordered jsonb array of ids; images, PDF and text preview inline',
  belongsTo: 'foreign key, preloaded, restrict on delete',
  user: 'users foreign key, restrict on delete; choices are active members of the record unit or its ancestors; related as { id, fullName }',
  orgUnit:
    "org_units foreign key, restrict on delete; types limits it to declared unit types; choices are units in the actor's scope; related as { id, name, code, _title }; imported by code",
  hasMany: 'child resource; inline rows saved with the parent',
  lookup: 'lookups group key',
}
export const FIELD_OPTIONS = [
  'required',
  'unique (partial, active rows)',
  'sortable',
  'searchable (generated tsvector)',
  'filterable',
  'permissionLevel',
  'sequence',
  'sequenceFormat (ORD-{YYYY}-{0000}: counter per year; systemSave with a reason keeps an imported number)',
  'column',
  "default (create prefill, server default and column default; 'today' on date or a function ({ actor, today, timeZone }) evaluated per request)",
  'visibleWhen ({ sibling: value | values }; hidden fields are stored empty and not required)',
  "min / max (length, numeric limit or count; date/datetime: a value, 'today' or 'now', relative limits checked on new or changed values)",
  'pattern (anchored RegExp source)',
  'format (string: email, url or phone)',
  'precision / scale (decimal, percent)',
  'options (enum, multiSelect)',
  'resource / table (manyToMany)',
  'choices.where (belongsTo: only matching targets are offered or newly chosen; existing links are kept)',
]
export const RESOURCE_OPTIONS = [
  'scoped (required)',
  "scope.from (the unit follows a required belongsTo parent; scope.or lists further optional parents, the first non-empty one decides; scope.fallback: 'root' places a record without a parent in the single root unit)",
  'title (fields that name the record in relations, pickers, tasks and approvals)',
  'submittable (docStatus, submit/cancel/amend-by-copy)',
  'version (optimistic locking, default with submittable)',
  'unique (composite combinations of fields, partial over active rows)',
  'list / form / show / serialize / hidden',
  'actions',
  'nav: false (the list leaves the navigation when a designed page of its application shows it)',
  'hooks.beforeSave / hooks.afterSave',
  'validator / model (optional: without validator a VineJS validator is derived from the fields)',
]
/** Role assignment per organization unit (user_roles.org_unit_id), as ActorStore applies it. */
export const ROLE_ASSIGNMENT =
  "a role is assigned system-wide or in one organization unit (`UsersAdmin.assignRole(actorId, userId, roleId, orgUnitId)`, stored in `user_roles.org_unit_id`). A system-wide role applies its rules in every unit the user is a member of. A role assigned in a unit applies its rules only to scoped records of that unit and its descendants, still within the user's unit memberships, and grants nothing on central (`scoped: false`) resources; privileged field access (`permissionLevel`) comes only from system-wide roles. Workflow SLA escalation `{ manager: roleKey }` goes to the holders of the role assigned in the approver's unit or the nearest ancestor unit (system-wide holders and the approver are not counted); `new RoleHolders(db).at(unitPath, roleKey)` answers the same question for any unit, and `.of(userId, unitPath)` lists the roles a user holds effective there (system-wide ones with a null unit), so applications never compute «the role in this unit» themselves; both return persons without sign-in unless `{ canSignIn: true }` is passed, and the `{ manager }` target passes it (ADR 058); approval and notify recipients `{ role }` are every active holder of the role, whatever the unit, and an approval keeps only those who can view the record."
export const CONDITION_OPERATORS = ['$eq', '$ne', '$in', '$lt', '$gt', '$like']
export const WORKFLOW_STEPS = [
  'condition',
  'update',
  'notify',
  'approval',
  'decision',
  'delay',
  'http',
  'end',
]

/**
 * AdulaJS services by concern. Every name is a public export of adula; a test
 * checks this list against the package entry so the catalog cannot drift.
 */
export const SERVICES: Record<string, string[]> = {
  'Resources and authorization': [
    'defineResource',
    'ResourceRegistry',
    'ResourceService',
    'createResourceController',
    'buildAbility',
    'accessibleBy',
    'loadRelated',
    'ActorStore',
    'packedResourceRules',
    'serialize',
    'RECORD_FEATURES',
    'featuresOf',
    'hasFeature',
  ],
  'Records and collaboration': [
    'RecordCollaboration',
    'followerListeners',
    'Assignments',
    'SavedViews',
    'logActivity',
    'ActivityAdmin',
  ],
  'Lists and dashboards': ['BulkActions', 'defineBulkActions', 'Dashboards', 'defineDashboard'],
  'Documents and workflows': [
    'defineWorkflow',
    'WorkflowEngine',
    'workflowListeners',
    'WorkflowDelegations',
  ],
  'Notifications and messages': [
    'notify',
    'notifyWithTemplate',
    'MessageTemplates',
    'deliverNotificationMail',
    'listenForNotifications',
    'NotificationsAdmin',
    'NotificationChannels',
    'inAppChannel',
    'mailChannel',
    'httpNotificationChannel',
    'HttpChannelSettings',
    'MailSettings',
    'MailDeliveryTest',
  ],
  'Integration': [
    'Webhooks',
    'signWebhook',
    'InboundWebhooks',
    'openApiDocument',
    'apiClientSource',
    'ImportBatches',
    'xlsxImportAdapter',
    'csvImportAdapter',
    'importFile',
    'renderPrintHtml',
    'htmlToPdf',
    'PrintTemplates',
    'SyncJobs',
    'defineSyncJob',
  ],
  'Security': [
    'UserInvitations',
    'UsersAdmin',
    'RolesAdmin',
    'RoleHolders',
    'TwoFactor',
    'canSignIn',
  ],
  'Organization and people': [
    'OrgUnitsAdmin',
    'moveOrgUnit',
    'UserAvatars',
    'UserPreferences',
    'definePreference',
  ],
  'Data and operations': [
    'sequence',
    'Settings',
    'SettingsAdmin',
    'publishOutbox',
    'consumeEvent',
    'recordMutation',
    'LookupsAdmin',
    'SequencesAdmin',
    'migrateStorage',
    'verifyBackup',
    'CloudBackups',
    'runtimeHealth',
    'InitialSetup',
    'Appearance',
  ],
  'Assistant': ['Assistant', 'AssistantSettings'],
}
export const EXTENSION_POINTS = [
  'Resource hooks (beforeSave, afterSave) inside the save transaction',
  'ResourceService.systemSave for module-decided writes (validator, hooks and audit, no role rules); ResourceService.rehome after a parent moves',
  'Assignment closing notes (Assignments closeNote: optional or required); managed assignments (managed: true) closed by module code with Assignments.close',
  'Page override: inertia/pages/<resource>/{index,form,show}.tsx replaces the generated page',
  'Application pages: Module.pages [{ key, label, route under /<module>, resource, action, icon }] are the first tabs of the application, before its resource lists (Module.tabs may interleave them); the sidebar shows one entry per application (ResourceService.applications, beside navigation)',
  'Organization unit types: the organization module alone declares Module.orgUnitTypes [{ key, label, parents? }] (ADR 057); creating, moving and OrgUnitsAdmin.retype check the declared type and its allowed parents, and adula:doctor reports org.types and org.type_parents; no application keeps a type or a hierarchy of its own',
  'Organization structure changes: a role rule on core.org_units (create, rename, code, retype, move, delete) assigned at the grandparent of the changed unit or higher, or deployment-wide; the root level belongs to the administrator (ADR 057 §5). OrgUnitsAdmin checks it under the tree lock (403 E_ORG_STRUCTURE); OrgUnitsAdmin.structure lists the allowed actions per unit; adula:doctor org.structure_roles',
  'Organization unit codes: org_units.code, unique per system or per type (Module.orgUnitCode.unique, ADR 057); OrgUnitsAdmin.setCode, adula:resource:migration org_units for the index, adula:doctor org.code_scope',
  'Persons without sign-in (ADR 058): UsersAdmin.createPerson adds a person with a name and an optional e-mail (core.users create, deployment-wide); UserInvitations.invite(actorId, { userId }) activates their sign-in on acceptance; UsersAdmin.stopSignIn stops it and keeps units and roles; never keep a parallel people table',
  "Organization unit fields: { type: 'orgUnit', types? } references the unit itself (ADR 057 §4): picker in the actor's scope of the declared types, 422 E_ORG_UNIT_VALUE on writes (systemSave skips scope, never type), import by code, unit delete refused with E_ORG_HAS_REFERENCES; reference a unit with it, never with a belongsTo to another application's table",
  "Organization unit profiles: Resource.orgUnitProfile { types? } keeps an application's facts about a unit, one live record per unit with the unit fixed (ADR 057); ResourceService.orgUnitProfiles(unitId, actor) for the unit page, adula:doctor org.profiles",
  'Person profiles: Resource.personProfile true keeps an application data about a person, one live record per person with the person fixed, identity keys refused (ADR 058); ResourceService.personProfiles(personId, actor) for the person page',
  'Application shortcuts: Module.links [{ module, tab?, label? }] show at the end of the tab row of the application, each only to users who may open its target (resolved in ResourceService.applications)',
  'Create links with defaults: /resources/<resource>/create?defaults[field]=value',
  'Domain events <module>.<resource>.{created,updated,deleted,submitted,cancelled,amended} with idempotent listeners',
  'Module workflows (Module.workflows) with versioned definitions',
  'Approval delegation while out of office (WorkflowDelegations; never widens record access)',
  'Step SLA deadlines (sla: hours, dueSoonHours, escalate overdue | notify | reassign, to a recipient or { manager: roleKey }) evaluated by the sla:evaluate job',
  'Message templates edited per deployment',
  'Outgoing webhooks and the bearer-token /api/v1 API',
  'Typed API client of the bearer-token API: GET /api/v1/client.ts per token, or node ace adula:client into clients/<system>/',
  'Signed inbound webhooks raising inbound.<source>.<event> through the outbox',
  'Application public surface: app/modules/<app>/public.ts declares what an application offers the others (values to read, checks); other applications import only that file (lint adula/no-cross-module-import), never query its tables (adula:doctor modules.boundaries), and list it in dependsOn',
]
export const OUTSIDE_ADULAJS = [
  'Dynamic fields or a field editor screen',
  'Runtime plugins',
  'A visual workflow editor',
  'Multi-tenant SaaS in one database (one deployment per organization)',
]

/** The capability catalog read by idea-review: generated, never hand-edited. */
export function capabilityCatalog(
  options: {
    registry?: ResourceRegistry
    commands?: string[]
    /** Each module's public.ts exports (#236), read from the project sources. */
    surfaces?: Record<string, string[]>
  } = {}
) {
  const lines = [
    `# AdulaJS capabilities (${ADULA_VERSION})`,
    '',
    'Generated by `node ace adula:capabilities`. Read this before proposing an application (a module under app/modules); anything not listed here is not provided by AdulaJS.',
    '',
    '## Resource definition',
    '',
    '| Field type | Storage |',
    '|---|---|',
    ...Object.entries(FIELD_TYPES).map(([type, storage]) => `| ${type} | ${storage} |`),
    '',
    `Field options: ${FIELD_OPTIONS.join(', ')}.`,
    '',
    `Resource options: ${RESOURCE_OPTIONS.join(', ')}.`,
    '',
    `Role rule conditions: ${CONDITION_OPERATORS.join(', ')} on scalar fields; unsupported conditions are refused. Organization scope is always added with AND. \`${ACTOR_ID}\` names the signed-in user on user fields, createdBy and updatedBy ($eq, $ne, $in), bound per request. A condition may cross one belongsTo level to a field of the linked record (\`{ 'plan.clinician': '${ACTOR_ID}' }\`, \`{ 'employee.facility': 'KHN' }\`): SQL tests it with EXISTS over the live (not soft-deleted) record, CASL reads that record (\`loadRelated\`), and a missing or deleted link matches nothing, so deny rules cannot use it. Deeper paths, non-belongsTo paths and unknown fields are refused when the role or module is registered. Use it instead of copying a related value into the resource. \`'$role.unit'\` (ADR 064) names the unit a role is assigned at with its descendants, on orgUnit fields of the resource or across one belongsTo level (\`{ unit: '$role.unit' }\`, \`{ 'parent.unit': '$role.unit' }\`), alone and in allow rules: a unit-assigned role then acts on the records of its unit, scoped or not; a deployment-wide assignment grants nothing through it.`,
    '',
    `Role assignment: ${ROLE_ASSIGNMENT}`,
    '',
    `Workflow steps: ${WORKFLOW_STEPS.join(', ')}. Workflow and step names: ${WORKFLOW_NAME_RULE} (for example release_approval, notify_approved).`,
    '',
    '## Services',
    '',
    ...Object.entries(SERVICES).map(
      ([area, names]) => `- **${area}:** ${names.map((name) => `\`${name}\``).join(', ')}`
    ),
    '',
    '## Extension points',
    '',
    ...EXTENSION_POINTS.map((point) => `- ${point}`),
    '',
    '## Outside AdulaJS',
    '',
    ...OUTSIDE_ADULAJS.map((point) => `- ${point}`),
  ]
  if (options.commands?.length)
    lines.push('', '## Commands', '', ...options.commands.map((command) => `- \`${command}\``))
  if (options.registry) {
    lines.push('', '## This project', '')
    const modules = options.registry.modules()
    if (!modules.length) lines.push('No modules are registered yet.')
    for (const module of modules) {
      lines.push(`### ${module.name} — ${module.label.ar}`, '')
      if (module.dependsOn.length) lines.push(`Depends on: ${module.dependsOn.join(', ')}`, '')
      const surface = options.surfaces?.[module.name]
      if (surface)
        lines.push(
          `Public surface (app/modules/${module.name}/public.ts): ${
            surface.length
              ? surface.map((name) => `\`${name}\``).join(', ')
              : 'nothing exported yet'
          }`,
          ''
        )
      for (const resource of module.resources)
        lines.push(
          `- \`${resource.name}\` (${resource.label.ar}; ${resource.scoped ? 'scoped' : 'central'}${resource.submittable ? ', submittable' : ''}): ${Object.entries(
            resource.fields
          )
            .map(
              ([key, field]) =>
                `${key}:${field.type}${'resource' in field ? `→${field.resource}` : ''}`
            )
            .join(', ')}`
        )
      for (const workflow of module.workflows ?? [])
        lines.push(
          `- workflow \`${workflow.name}@${workflow.version}\` on ${workflow.resource}: ${Object.keys(workflow.steps).join(' → ')}`
        )
      lines.push('')
    }
  }
  return `${lines.join('\n').trimEnd()}\n`
}
