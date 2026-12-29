import { Deferred, router, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { History, Pencil, Plus } from 'lucide-react'
import type {
  Assignment,
  RelatedSection,
  RecordCollaborationState,
  RecordFeature,
  ResourceActivity,
  ResourceChildren as Children,
  ResourceDescription,
  ResourceShow as Show,
  SerializedRecord,
  WorkflowRun,
} from 'adula'
import { Badge } from '~/components/ui/badge'
import { UserAvatar } from '~/components/ui/user-avatar'
import { Button } from '~/components/ui/button'
import { useUiPreferences } from '~/components/ui/ui-preferences'
import { Can } from '~/components/ui/can'
import { arabicText, recordCount, useMessages, type Translate } from '~/components/ui/messages'
import { Skeleton } from '~/components/ui/skeleton'
import { ResourceActions } from '~/components/ui/resource-actions'
import { ResourceValue, formatDatetime, type LookupOptions } from '~/components/ui/resource-value'
import { relationText } from '~/components/ui/field_values'
import { RecordCollaboration } from '~/components/ui/record-collaboration'
import { RecordAssignments } from '~/components/ui/record-assignments'
import { RecordWorkflows } from '~/components/ui/record-workflows'
import { RecordPrint } from '~/components/ui/record-print'
import {
  RecordFooter,
  RecordFooterClose,
  openRecord,
  plainClick,
} from '~/components/ui/resource-surface'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'

export type ResourceChildren = Children
const meta = new Set(['id', 'version', 'docStatus', 'orgUnitId'])
const activityLabels: Record<string, string> = {
  create: 'إنشاء السجل',
  update: 'تعديل السجل',
  delete: 'حذف السجل',
  submit: 'اعتماد المستند',
  cancel: 'إلغاء الاعتماد',
  amend: 'تعديل بعد الاعتماد',
  assignment_closed: 'إغلاق مهمة مع السجل',
  printed: 'طباعة السجل بقالب',
}

export function documentStatus(status: unknown, t: Translate = arabicText) {
  return status === 1 ? t('معتمد') : status === 2 ? t('ملغي') : t('مسودة')
}

type Summary = 'collaboration' | 'assignments' | 'workflows'
type ShownView = { mode?: string; resource?: { name?: string }; result?: { data?: { id?: unknown } } }
type SummaryProps = { view?: ShownView; overlay?: { view?: ShownView } }

/** Where the page keeps this record's show view: the dialog over a list, or the record page. */
function shownView(props: SummaryProps, name: string, id: unknown) {
  const matches = (view?: ShownView) =>
    view?.mode === 'show' &&
    view.resource?.name === name &&
    String(view.result?.data?.id) === String(id)
  if (matches(props.overlay?.view)) return 'overlay' as const
  if (matches(props.view)) return 'page' as const
  return null
}

/**
 * Writes a section's fresh summary back into the record's view on the current history entry.
 * Back and Forward render a page from history without a request, so a comment, task or
 * decision added here stays on screen after them (#103). No request is sent.
 */
function keepSummary(name: string, id: unknown, key: Summary, value: unknown) {
  router.replace({
    url: window.location.pathname + window.location.search + window.location.hash,
    // The page's deferred props are loaded already, or still on their way: not loaded again.
    ...({ deferredProps: undefined } as object),
    props: (props: Record<string, unknown>) => {
      const where = shownView(props as SummaryProps, name, id)
      if (where === 'overlay') {
        const overlay = props.overlay as { view: object }
        return { ...props, overlay: { ...overlay, view: { ...overlay.view, [key]: value } } }
      }
      if (where === 'page')
        return { ...props, view: { ...(props.view as object), [key]: value } }
      return props
    },
    preserveState: true,
    preserveScroll: true,
  })
}

export function ResourceShow({
  resource,
  result,
  lookups = {},
  childResources = {},
  childrenData,
  relatedResources = {},
  relatedData,
  activity,
  collaboration,
  assignments,
  workflows,
  onEdit,
  onAction,
}: {
  resource: ResourceDescription
  result: Show
  lookups?: LookupOptions
  childResources?: Record<string, ResourceDescription>
  childrenData?: ResourceChildren
  /** Descriptions of the resources the related sections list, by resource name (ADR 060). */
  relatedResources?: Record<string, ResourceDescription>
  /** Records of other resources linked to this one, each through the actor's own list. */
  relatedData?: RelatedSection[]
  activity?: ResourceActivity
  /** Read with the record (#103): the sections render complete and fetch nothing on mount. */
  collaboration?: RecordCollaborationState
  assignments?: Assignment[]
  workflows?: WorkflowRun[]
  /** Replaces the edit link (record dialogs switch to the form in place). */
  onEdit?: () => void
  /** Called after a record action instead of reloading or leaving the page. */
  onAction?: (action: string) => void
}) {
  const { calendar } = useUiPreferences()
  const { t, label } = useMessages()
  const base = `/resources/${resource.name}/${result.data.id}`
  // A view of this record held by the page (not, say, a custom page's own copy) is kept fresh.
  const held = shownView(usePage<SummaryProps>().props, resource.name, result.data.id) !== null
  const keep = (key: Summary) =>
    held ? (value: unknown) => keepSummary(resource.name, result.data.id, key, value) : undefined
  // The record features the resource offers (ADR 063); every one when it declares none.
  const offers = (feature: RecordFeature) => !resource.features || resource.features.includes(feature)
  const fields = resource.fields.filter(
    (field) =>
      resource.show.includes(field.key) &&
      field.type !== 'hasMany' &&
      // A related column shows «غير متاح» rather than disappearing (ADR 062).
      (field.key in result.data || field.relatedColumn !== undefined)
  )
  const children = resource.fields.filter(
    (field) => field.type === 'hasMany' && resource.show.includes(field.key)
  )
  const fieldLabel = (key: string) => {
    const field = resource.fields.find((entry) => entry.key === key)
    return field ? label(field.label) : key
  }
  const columnLabel = (field: ResourceDescription['fields'][number] | undefined) =>
    field ? label(field.label) : undefined
  return (
    <div className="max-w-5xl space-y-6">
      {resource.submittable && (
        <Badge
          variant={result.data.docStatus === 1 ? 'default' : 'secondary'}
          className={result.data.docStatus === 2 ? 'bg-destructive/10 text-destructive' : ''}
        >
          {documentStatus(result.data.docStatus, t)}
        </Badge>
      )}
      <RecordFooter>
        <div className="me-auto flex flex-wrap items-center gap-2">
          {offers('print') && <RecordPrint resource={resource.name} id={result.data.id as number} />}
          <ResourceActions
            resource={resource.name}
            id={result.data.id as number}
            version={result.data.version ?? undefined}
            permissions={result.permissions}
            requireReason={resource.requireCancelReason}
            onDone={(action) =>
              onAction
                ? onAction(action)
                : action === 'delete'
                  ? router.visit(`/resources/${resource.name}`)
                  : router.reload()
            }
          />
        </div>
        <RecordFooterClose />
        <Can permissions={result.permissions} action="update">
          {onEdit ? (
            <Button onClick={onEdit}>
              <Pencil size={15} />
              {t('تعديل السجل')}
            </Button>
          ) : (
            <Button asChild>
              {/* The same dialog switches to the form: the record page stays mounted. */}
              <Link href={`${base}/edit`} preserveState preserveScroll>
                <Pencil size={15} />
                {t('تعديل السجل')}
              </Link>
            </Button>
          )}
        </Can>
      </RecordFooter>
      <dl className="grid gap-7 rounded-xl border bg-card p-7 md:grid-cols-2">
        {fields.map((field) => (
          <div
            key={field.key}
            className={['text', 'json'].includes(field.type) ? 'md:col-span-2' : ''}
          >
            <dt className="mb-2 text-xs text-muted-foreground">{label(field.label)}</dt>
            <dd className="break-words text-sm whitespace-pre-wrap">
              <ResourceValue
                field={field}
                row={result.data}
                related={result.related}
                lookups={lookups}
              />
            </dd>
          </div>
        ))}
        {resource.scoped && result.data.orgUnitId !== undefined && (
          <div>
            <dt className="mb-2 text-xs text-muted-foreground">{t('الوحدة التنظيمية')}</dt>
            {/* The server sends the unit's name; without it the unit is labelled, never its id. */}
            <dd className="text-sm">
              {relationText(
                result.related.orgUnitId?.find(
                  (unit) => String(unit.id) === String(result.data.orgUnitId)
                ),
                result.data.orgUnitId,
                t('وحدة غير متاحة')
              )}
            </dd>
          </div>
        )}
      </dl>
      {children.length > 0 && (
        <Deferred data="childrenData" fallback={<SectionSkeleton title={t('البنود')} row="empty" />}>
          <div className="space-y-5">
            {children.map((field) => {
              const group = childrenData?.[field.key]
              if (!group) return null
              const child = childResources[field.key]
              const columns = child
                ? child.fields.filter(
                    (entry) => child.list.includes(entry.key) && entry.type !== 'hasMany'
                  )
                : []
              const keys = columns.length
                ? columns.map((entry) => entry.key)
                : [...new Set(group.rows.flatMap((row) => Object.keys(row)))].filter(
                    (key) => !meta.has(key)
                  )
              return (
                <section
                  key={field.key}
                  aria-label={label(field.label)}
                  className="rounded-xl border bg-card"
                >
                  <div className="flex items-center justify-between border-b px-7 py-4">
                    <h2 className="text-sm font-semibold">{label(field.label)}</h2>
                    <span className="text-xs text-muted-foreground">
                      {t('{count} بند', { count: group.rows.length })}
                      {group.hasMore ? ` · ${t('تظهر أول 100 بند متاح')}` : ''}
                    </span>
                  </div>
                  {group.rows.length ? (
                    <div>
                      <Table className="min-w-[480px]">
                        <TableHeader>
                          <TableRow>
                            {keys.map((key) => (
                              <TableHead
                                key={key}
                                scope="col"
                              >
                                {columnLabel(columns.find((entry) => entry.key === key)) ?? key}
                              </TableHead>
                            ))}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {group.rows.map((row) => (
                            <TableRow key={String(row.id)}>
                              {keys.map((key) => {
                                const column = columns.find((entry) => entry.key === key)
                                return (
                                  <TableCell key={key} className="whitespace-normal">
                                    {column ? (
                                      <ResourceValue field={column} row={row} lookups={lookups} />
                                    ) : (
                                      plain(row, key)
                                    )}
                                  </TableCell>
                                )
                              })}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  ) : (
                    <p className="px-7 py-6 text-xs text-muted-foreground">
                      {t('لا توجد بنود متاحة.')}
                    </p>
                  )}
                </section>
              )
            })}
          </div>
        </Deferred>
      )}
      {Object.keys(relatedResources).length > 0 && (
        <Deferred
          data="relatedData"
          fallback={<SectionSkeleton title={t('السجلات المرتبطة')} heading="py-3" row="empty" />}
        >
          <div className="space-y-5">
            {(relatedData ?? []).map((section) => (
              <RelatedRecords
                key={section.key}
                section={section}
                parent={String(result.data.id)}
                description={relatedResources[section.resource]}
              />
            ))}
          </div>
        </Deferred>
      )}
      {resource.submittable && (
        <RecordWorkflows
          resource={resource.name}
          id={result.data.id as number}
          initial={workflows}
          onChange={keep('workflows')}
        />
      )}
      {offers('assignments') && (
        <RecordAssignments
          resource={resource.name}
          id={result.data.id as number}
          canAssign={Boolean(result.permissions.update)}
          initial={assignments}
          onChange={keep('assignments')}
        />
      )}
      {(['comments', 'follow', 'tags', 'history'] as const).some(offers) && (
        <RecordCollaboration
          resource={resource}
          id={result.data.id as number}
          initial={collaboration}
          onChange={keep('collaboration')}
        />
      )}
      {offers('activity') && (
        <Deferred data="activity" fallback={<SectionSkeleton title={t('سجل النشاط')} row="entry" />}>
          <section aria-label={t('سجل النشاط')} className="rounded-xl border bg-card">
            <div className="flex items-center gap-2 border-b px-7 py-4">
              <History size={16} className="text-muted-foreground" />
              <h2 className="text-sm font-semibold">{t('سجل النشاط')}</h2>
              <span className="ms-auto text-xs text-muted-foreground">
                {t('آخر {count} إجراء', { count: activity?.length ?? 0 })}
              </span>
            </div>
            {activity?.length ? (
              <ol className="divide-y">
                {activity.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-7 py-3 text-sm"
                  >
                    <span className="font-medium">
                      {activityLabels[entry.action] ? t(activityLabels[entry.action]) : entry.action}
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                      {entry.actorId ? (
                        <UserAvatar
                          user={{
                            id: entry.actorId,
                            name: entry.actorName,
                            avatarUrl: entry.actorAvatarUrl,
                          }}
                          size="xs"
                        />
                      ) : null}
                      {entry.actorName ?? t('مستخدم #{id}', { id: String(entry.actorId) })}
                    </span>
                    <time
                      dateTime={entry.createdAt}
                      className="text-xs text-muted-foreground tabular-nums"
                    >
                      {formatDatetime(entry.createdAt, calendar)}
                    </time>
                    {entry.reason && (
                      <span className="basis-full break-words text-xs text-muted-foreground">
                        {t('السبب: {reason}', { reason: entry.reason })}
                      </span>
                    )}
                    {entry.fields.length > 0 && (
                      <span className="basis-full text-xs text-muted-foreground">
                        {t('الحقول: {fields}', {
                          fields: entry.fields.map(fieldLabel).join(t('، ')),
                        })}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="px-7 py-6 text-xs text-muted-foreground">{t('لا يوجد نشاط مسجل بعد.')}</p>
            )}
          </section>
        </Deferred>
      )}
    </div>
  )
}

function plain(row: SerializedRecord, key: string) {
  const value = row[key]
  if (value === null || value === undefined) return '—'
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

/**
 * One related section (ADR 060): the newest records of another resource that link to this
 * one, as the actor's own list returns them. Rows open their records, in the same dialog when
 * this record is shown in one; «عرض الكل» opens that list filtered to this record; «إضافة»
 * opens its create form linked to this record, which returns here after saving.
 */
function RelatedRecords({
  section,
  parent,
  description,
}: {
  section: RelatedSection
  parent: string
  description?: ResourceDescription
}) {
  const { t, label } = useMessages()
  // Shown in a record dialog over a list: a row swaps the dialog to its record in place.
  const inDialog = Boolean(usePage<{ overlay?: unknown }>().props.overlay)
  const columns = description
    ? description.fields.filter(
        (entry) =>
          description.list.includes(entry.key) &&
          entry.type !== 'hasMany' &&
          entry.key !== section.field
      )
    : []
  const keys = columns.length
    ? columns.map((entry) => entry.key)
    : [...new Set(section.rows.flatMap((row) => Object.keys(row)))].filter(
        (key) => !meta.has(key) && key !== section.field
      )
  const list = `/resources/${section.resource}`
  const link = `${encodeURIComponent(`related[${section.field}]`)}=${encodeURIComponent(parent)}`
  const defaults = `${encodeURIComponent(`defaults[${section.field}]`)}=${encodeURIComponent(parent)}`
  const title = label(section.label)
  return (
    <section aria-label={title} className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-7 py-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        <span className="text-xs text-muted-foreground">
          {section.hasMore
            ? t('أحدث {count} سجلات', { count: section.rows.length })
            : recordCount(section.rows.length, t)}
        </span>
        <div className="ms-auto flex items-center gap-1">
          {section.canCreate && (
            <Button asChild variant="ghost" size="sm">
              <Link href={`${list}/create?${defaults}&return=related`}>
                <Plus size={15} />
                {t('إضافة سجل')}
              </Link>
            </Button>
          )}
          {section.rows.length > 0 && (
            <Button asChild variant="ghost" size="sm">
              <Link href={`${list}?${link}`}>{t('عرض الكل')}</Link>
            </Button>
          )}
        </div>
      </div>
      {section.rows.length ? (
        <Table className="min-w-[480px]">
          <TableHeader>
            <TableRow>
              {keys.map((key) => (
                <TableHead key={key} scope="col">
                  {(() => {
                    const column = columns.find((entry) => entry.key === key)
                    return column ? label(column.label) : key
                  })()}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {section.rows.map((row) => (
              <TableRow key={String(row.id)}>
                {keys.map((key, index) => {
                  const column = columns.find((entry) => entry.key === key)
                  const value = column ? (
                    <ResourceValue
                      field={column}
                      row={row}
                      related={section.related}
                      lookups={section.lookups}
                    />
                  ) : (
                    plain(row, key)
                  )
                  return (
                    <TableCell key={key} className="whitespace-normal">
                      {index === 0 ? (
                        <Link
                          href={`${list}/${String(row.id)}`}
                          onClick={(event) => {
                            if (!inDialog || !plainClick(event)) return
                            event.preventDefault()
                            void openRecord(section.resource, String(row.id), 'show', {
                              label: description?.label ?? title,
                            })
                          }}
                          className="font-medium underline-offset-4 hover:underline focus-visible:underline"
                        >
                          {value}
                        </Link>
                      ) : (
                        value
                      )}
                    </TableCell>
                  )
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="px-7 py-6 text-xs text-muted-foreground">{t('لا توجد سجلات مرتبطة.')}</p>
      )}
    </section>
  )
}

/**
 * A deferred section's placeholder (#307). The number of rows is unknown until the section
 * loads, so the placeholder is never taller than the section's shortest loaded state: a heading
 * of the loaded heading's height, then one row as tall as the section's empty message (line
 * items, related records) or as one entry (activity). The page can grow when the section
 * arrives, but never shrinks under the reader.
 */
function SectionSkeleton({
  title,
  heading = 'py-4',
  row,
}: {
  title: string
  /** The loaded heading's vertical padding around its 20px line. */
  heading?: 'py-3' | 'py-4'
  /** `empty`: as tall as «لا توجد ...» (64px); `entry`: as one activity entry (44px). */
  row: 'empty' | 'entry'
}) {
  const { t } = useMessages()
  return (
    <section
      role="status"
      aria-label={t('جارٍ تحميل {section}', { section: title })}
      className="rounded-xl border bg-card"
    >
      <div className={`border-b px-7 ${heading}`}>
        <Skeleton className="h-5 w-32" />
      </div>
      <div className={row === 'empty' ? 'px-7 py-6' : 'px-7 py-3'}>
        <Skeleton className={row === 'empty' ? 'h-4 w-full' : 'h-5 w-full'} />
      </div>
    </section>
  )
}
