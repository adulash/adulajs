import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type MouseEvent,
  type RefObject,
} from 'react'
import { InfiniteScroll, router, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { tableFeatures, useTable } from '@tanstack/react-table'
import {
  elementScroll,
  observeElementOffset,
  observeElementRect,
  observeWindowOffset,
  observeWindowRect,
  useVirtualizer,
  windowScroll,
} from '@tanstack/react-virtual'
import axios from 'axios'
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Download,
  FileSpreadsheet,
  FileText,
  Inbox,
  ListChecks,
  Loader2,
  Bookmark,
  BookmarkPlus,
  ChevronsUpDown,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import type {
  ResourceDescription,
  ResourceField,
  ResourceList,
  SavedView,
  SavedViewQuery,
  RecordPermissions,
  SerializedRecord,
  UiPreferences,
} from 'adula'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Checkbox } from '~/components/ui/checkbox'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '~/components/ui/command'
import { Dialog, DialogClose } from '~/components/ui/dialog'
import { LongDialogContent } from '~/components/ui/long-dialog'
import { Label } from '~/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { useUiPreferences } from '~/components/ui/ui-preferences'
import { recordCount, useMessages } from '~/components/ui/messages'
import { Can } from '~/components/ui/can'
import { Input } from '~/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'
import { ResourceActions } from '~/components/ui/resource-actions'
import {
  openRecord,
  plainClick,
  prefetchRecord,
  rememberListView,
} from '~/components/ui/resource-surface'
import {
  displayValue,
  relatedUser,
  type LookupOptions,
  type Option,
} from '~/components/ui/resource-value'
import { foldedFilter, relationText } from '~/components/ui/field_values'
import { UserAvatar } from '~/components/ui/user-avatar'
import {
  FilterControl,
  describeFilter,
  filterValueLabel,
  type FilterLabels,
} from '~/components/ui/list-filters'
import {
  BulkBar,
  RestoreAction,
  actionScope,
  useBulkActions,
  type BulkAction,
} from '~/components/ui/resource-bulk'
import {
  clearFilter,
  exportHref,
  fromSavedFilter,
  listUrl,
  readFilters,
  selectionState,
  serverMessage,
  toSavedFilter,
  toggleSelection,
  writeFilter,
  type FieldFilter,
} from '~/components/ui/list_query'

/** Below this figure the server counts exactly instead of estimating (#111). */
export const EXACT_COUNT_LIMIT = 1000
/** The actions column while the table scrolls sideways: pinned, with a shadow toward the cells. */
const pinned = 'sticky end-0 z-[1] shadow-[0_0_12px_color-mix(in_oklab,var(--foreground)_12%,transparent)]'
/** Rows above this count render through the virtualizer (plan section 13). */
export const VIRTUAL_ROWS = 200
const ROW_HEIGHT = 52
const PAGE_SIZE = 100
const features = tableFeatures({})
const noLookups: LookupOptions = {}
const noSavedViews: SavedView[] = []
const noPermissions: RecordPermissions = {}

/**
 * The interface text and calendar for the list, read from the page once by DataTable (#104).
 * Rows and cells read them here, not through usePage, so a page change that leaves them as
 * they were (a record dialog opening, switching or closing) does not render the rows.
 */
type ListText = ReturnType<typeof useMessages> & { calendar: UiPreferences['calendar'] }
const ListTextContext = createContext<ListText | null>(null)
function useListText() {
  const text = useContext(ListTextContext)
  if (!text) throw new Error('useListText must be used inside DataTable')
  return text
}

/**
 * List-layer keys of the description (ADR 046). Older servers omit them: no «المحذوفات»
 * toggle, and the server export stays available.
 */
type ListDescription = ResourceDescription & {
  trash?: boolean
  exportable?: boolean
  bulk?: boolean
}

/**
 * The nearest ancestor that scrolls vertically, or null when the page (window) scrolls (#109).
 * The walk starts above the table section, so the table's own horizontal overflow never counts;
 * `overflow-x: auto` alone makes an element's overflow-y auto without making it scroll.
 */
function scrollingAncestor(node: HTMLElement | null) {
  for (
    let element = node?.parentElement ?? null;
    element && element !== document.body && element !== document.documentElement;
    element = element.parentElement
  ) {
    const { overflowY } = getComputedStyle(element)
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      element.scrollHeight > element.clientHeight
    )
      return element
  }
  return null
}

/**
 * The list scrolls with the workspace (#109): its scroller is the page or a scrolling content
 * column, resolved after mount (undefined until then) and again when an ancestor starts scrolling.
 */
function useScrollParent(anchor: RefObject<HTMLElement | null>, revision: unknown) {
  const [parent, setParent] = useState<HTMLElement | null | undefined>(undefined)
  useLayoutEffect(() => {
    const resolve = () => setParent(scrollingAncestor(anchor.current))
    resolve()
    const scrolled = (event: Event) => {
      const target = event.target
      if (target instanceof HTMLElement && anchor.current && target.contains(anchor.current))
        resolve()
    }
    window.addEventListener('resize', resolve)
    document.addEventListener('scroll', scrolled, { capture: true, passive: true })
    return () => {
      window.removeEventListener('resize', resolve)
      document.removeEventListener('scroll', scrolled, { capture: true })
    }
  }, [anchor, revision])
  return parent
}

/**
 * Runs `measure` on the next frame, at most once per frame. A ResizeObserver callback that
 * changes layout (the table's overflow class) would otherwise report an observer loop.
 */
function framed(measure: () => void) {
  let frame = 0
  return {
    run: () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    },
    cancel: () => cancelAnimationFrame(frame),
  }
}

/** Where the rows start inside the scroller, for the virtualizer's `scrollMargin`. */
function useScrollMargin(
  target: RefObject<HTMLElement | null>,
  parent: HTMLElement | null | undefined,
  active: boolean
) {
  const [margin, setMargin] = useState(0)
  useLayoutEffect(() => {
    if (!active || parent === undefined) return
    const measure = () => {
      const element = target.current
      if (!element) return
      const top = element.getBoundingClientRect().top
      setMargin(
        Math.round(
          parent === null
            ? top + window.scrollY
            : top - parent.getBoundingClientRect().top + parent.scrollTop
        )
      )
    }
    measure()
    const next = framed(measure)
    const observer = new ResizeObserver(next.run)
    observer.observe(parent ?? document.body)
    window.addEventListener('resize', next.run)
    return () => {
      next.cancel()
      observer.disconnect()
      window.removeEventListener('resize', next.run)
    }
  }, [target, parent, active])
  return margin
}

/** Whether the table is wider than its section, measured as the columns render (#109). */
function useOverflowing(
  wrapper: RefObject<HTMLElement | null>,
  table: RefObject<HTMLElement | null>
) {
  const [overflowing, setOverflowing] = useState(false)
  useLayoutEffect(() => {
    const measure = () => {
      if (wrapper.current && table.current)
        setOverflowing(table.current.offsetWidth > wrapper.current.clientWidth + 1)
    }
    measure()
    const next = framed(measure)
    const observer = new ResizeObserver(next.run)
    if (wrapper.current) observer.observe(wrapper.current)
    if (table.current) observer.observe(table.current)
    return () => {
      next.cancel()
      observer.disconnect()
    }
  }, [wrapper, table])
  return overflowing
}

/** The file name from `Content-Disposition`, or null. */
function attachmentName(header: unknown) {
  if (typeof header !== 'string') return null
  const encoded = header.match(/filename\*=UTF-8''([^;]+)/i)
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1])
    } catch {
      // Fall through to the plain name.
    }
  }
  return header.match(/filename="?([^";]+)"?/i)?.[1] ?? null
}

type DataTableProps = {
  resource: ResourceDescription
  result: ResourceList
  lookups?: LookupOptions
  savedViews?: SavedView[]
  /** The «المحذوفات» list of `/resources/:name/trash`: rows offer restore only. */
  trashed?: boolean
  /**
   * The actor's bulk actions sent with the page (#108); without them the table loads them
   * after mounting and the selection column appears in a second render.
   */
  bulkActions?: BulkAction[]
}

/**
 * The page's list. It reads the page here only: every visit changes the page, a record
 * dialog's too, and what the list needs from it (its own URL, which stays the list's while a
 * dialog is open, the created record, the interface text) does not change then, so the memoised
 * body and its rows do not render again (#104).
 */
export function DataTable(props: DataTableProps) {
  const { calendar } = useUiPreferences()
  const messages = useMessages()
  const page = usePage<{ overlay?: { list?: unknown }; created?: string }>()
  const url = listUrl(page.url, page.props.overlay)
  const text = useMemo(() => ({ ...messages, calendar }), [messages, calendar])
  return (
    <ListTextContext.Provider value={text}>
      <DataTableBody {...props} url={url} created={page.props.created} />
    </ListTextContext.Provider>
  )
}

const DataTableBody = memo(function DataTableBody({
  resource,
  result,
  lookups = noLookups,
  savedViews = noSavedViews,
  trashed = false,
  bulkActions: initialBulkActions,
  url,
  created,
}: DataTableProps & {
  /** The list's address, also while a record dialog is open over it. */
  url: string
  /** The record just created from this list, pinned first and highlighted. */
  created?: string
}) {
  const { t, label, locale, calendar } = useListText()
  const description = resource as ListDescription
  const query = useMemo(() => new URL(url, 'http://localhost').searchParams, [url])
  const listPath = `/resources/${resource.name}${trashed ? '/trash' : ''}`
  const [search, setSearch] = useState(query.get('search') ?? '')
  const [failure, setFailure] = useState('')
  const [queryFailure, setQueryFailure] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportFailure, setExportFailure] = useState('')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const labels = useRef<FilterLabels>({})
  const section = useRef<HTMLElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const tableElement = useRef<HTMLTableElement>(null)
  const body = useRef<HTMLTableSectionElement>(null)
  const sentinel = useRef<HTMLDivElement>(null)
  const scroller = useRef<ComponentRef<typeof InfiniteScroll>>(null)
  const offered = useBulkActions(resource.name, description.bulk !== false, initialBulkActions)
  // The «المحذوفات» list offers restore only; the active list everything else.
  const bulkActions = offered.filter(
    (action) => actionScope(action) === (trashed ? 'trash' : 'records')
  )
  // Opening one of this list's records remembers the view, so closing the dialog returns to it.
  useEffect(
    () =>
      router.on('before', (event) => {
        const { pathname } = event.detail.visit.url
        if (pathname.startsWith(`/resources/${resource.name}/`)) rememberListView(pathname)
      }),
    [resource.name]
  )
  // Inertia merges `result.data` page by page; permissions and labels of earlier pages accumulate here.
  const store = useRef<{
    source: ResourceList | null
    permissions: ResourceList['permissions']
    related: ResourceList['related']
    /** The first page's count; later pages send none (#111). */
    total: number | undefined
  }>({ source: null, permissions: {}, related: {}, total: undefined })
  if (store.current.source !== result) {
    const related = { ...store.current.related }
    for (const [key, rows] of Object.entries(result.related))
      related[key] = [
        ...new Map([...(related[key] ?? []), ...rows].map((row) => [String(row.id), row])).values(),
      ]
    store.current = {
      source: result,
      permissions: { ...store.current.permissions, ...result.permissions },
      related,
      total: result.meta.estimatedTotal ?? store.current.total,
    }
  }
  const { permissions, related, total } = store.current
  const fields = useMemo(
    () =>
      resource.fields.filter(
        (field) => resource.list.includes(field.key) && field.type !== 'hasMany'
      ),
    [resource]
  )
  const filterable = fields.filter((field) => field.filterable)
  const filters = readFilters(
    query,
    filterable.map((field) => field.key)
  )
  const activeFilters = filterable.filter((field) => filters[field.key])
  // «عرض الكل» from a record's related section (ADR 060): only that record's rows, removable.
  const relatedKey = [...query.keys()].find((key) => /^related\[[^\]]+\]$/.test(key))
  const relatedField = relatedKey
    ? resource.fields.find((field) => `related[${field.key}]` === relatedKey)
    : undefined
  const relatedId = relatedKey ? (query.get(relatedKey) ?? '') : ''
  const table = useTable({
    features,
    data: result.data,
    columns: fields.map((field) => ({ accessorKey: field.key, id: field.key })),
    getRowId: (row) => String(row.id),
  })
  const rows = table.getRowModel().rows
  // A record created from this list is pinned first (closeCreated, pinCreated): highlighted
  // for a moment and scrolled into view, whatever the sort and however far the list scrolled.
  const [highlighted, setHighlighted] = useState<string | null>(null)
  useEffect(() => {
    if (!created) return
    setHighlighted(created)
    const timer = setTimeout(() => setHighlighted(null), 2400)
    return () => clearTimeout(timer)
  }, [created])
  const loadedIds = rows.map((row) => row.id)
  const selectable = bulkActions.length > 0
  const columns = fields.length + 1 + (selectable ? 1 : 0)
  const virtualized = rows.length > VIRTUAL_ROWS
  const scrollParent = useScrollParent(section, rows.length)
  const windowScrolling = scrollParent === null
  const scrollMargin = useScrollMargin(body, scrollParent, virtualized)
  const overflowing = useOverflowing(container, tableElement)
  // One hook for both scrollers: the window observers replace the element ones (#109).
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () =>
      (windowScrolling ? window : (scrollParent ?? null)) as unknown as HTMLElement | null,
    observeElementRect: (windowScrolling
      ? observeWindowRect
      : observeElementRect) as unknown as typeof observeElementRect,
    observeElementOffset: (windowScrolling
      ? observeWindowOffset
      : observeElementOffset) as unknown as typeof observeElementOffset,
    scrollToFn: (windowScrolling ? windowScroll : elementScroll) as unknown as typeof elementScroll,
    initialOffset: () => (windowScrolling ? window.scrollY : (scrollParent?.scrollTop ?? 0)),
    scrollMargin,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    enabled: virtualized && scrollParent !== undefined,
    getItemKey: (index) => rows[index].id,
  })
  const scrollToCreated = useRef(virtual)
  scrollToCreated.current = virtual
  useEffect(() => {
    if (!created) return
    const row = body.current?.querySelector(`[data-row-id="${CSS.escape(created)}"]`)
    if (row) row.scrollIntoView({ block: 'nearest' })
    else scrollToCreated.current.scrollToIndex(0)
  }, [created])
  const items =
    virtualized && scrollParent !== undefined
      ? virtual.getVirtualItems()
      : rows.slice(0, virtualized ? VIRTUAL_ROWS : rows.length).map((_, index) => ({
          index,
          start: scrollMargin,
          end: scrollMargin,
        }))
  // Starts and ends include the rows' offset in the scroller; the spacers do not.
  const before = virtualized ? Math.max(0, (items[0]?.start ?? scrollMargin) - scrollMargin) : 0
  const after = virtualized
    ? Math.max(0, virtual.getTotalSize() - ((items.at(-1)?.end ?? scrollMargin) - scrollMargin))
    : 0
  // The next page loads as the end of the list nears the bottom of the scroller (#109).
  const loadNext = useRef(() => {})
  loadNext.current = () => {
    const element = sentinel.current
    if (!element || failure || !scroller.current?.hasNext()) return
    const bottom = scrollParent ? scrollParent.getBoundingClientRect().bottom : window.innerHeight
    if (element.getBoundingClientRect().top - bottom < 200) scroller.current.fetchNext()
  }
  useEffect(() => {
    if (scrollParent === undefined) return
    const target: HTMLElement | Window = scrollParent ?? window
    const scrolled = () => loadNext.current()
    target.addEventListener('scroll', scrolled, { passive: true })
    return () => target.removeEventListener('scroll', scrolled)
  }, [scrollParent])
  const go = (next: URLSearchParams) => {
    next.delete('cursor')
    setQueryFailure('')
    setSelected(new Set())
    const suffix = next.toString()
    router.get(
      `${listPath}${suffix ? `?${suffix}` : ''}`,
      {},
      {
        preserveScroll: true,
        // An invalid filter is 422 E_FILTER; show the server's message instead of the error page.
        onHttpException: (response) => {
          if (response.status !== 422) return
          setQueryFailure(
            serverMessage(response.data) ?? t('تعذر تطبيق التصفية. راجع القيم ثم أعد المحاولة.')
          )
          return false
        },
      }
    )
  }
  const navigate = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(query)
    for (const [key, value] of Object.entries(changes))
      value ? next.set(key, value) : next.delete(key)
    go(next)
  }
  const applyFilter = (key: string, filter: FieldFilter | null) => {
    const next = new URLSearchParams(query)
    writeFilter(next, key, filter)
    go(next)
  }
  const clearFilters = () => {
    const next = new URLSearchParams(query)
    for (const field of activeFilters) clearFilter(next, field.key)
    if (relatedKey) next.delete(relatedKey)
    go(next)
  }
  const sort = query.get('sort')
  const direction = query.get('direction') === 'desc' ? 'desc' : 'asc'
  const valueLabel = (field: ResourceField) => (raw: string) =>
    filterValueLabel(field, raw, {
      options: lookups[field.key],
      related: related[field.key],
      labels: labels.current[field.key],
      calendar,
      t,
      language: locale,
    })
  const remember = (key: string) => (choices: Option[]) => {
    labels.current[key] = {
      ...labels.current[key],
      ...Object.fromEntries(choices.map((choice) => [choice.value, choice.label])),
    }
  }
  // The server export reads the same filtered set as this list, page by page, up to its limit.
  const exportResults = async (format: 'csv' | 'xlsx') => {
    setExporting(true)
    setExportFailure('')
    try {
      const response = await axios.get<Blob>(exportHref(resource.name, query, format), {
        responseType: 'blob',
        headers: {
          Accept:
            format === 'xlsx'
              ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/json'
              : 'text/csv, application/json',
        },
      })
      const href = URL.createObjectURL(response.data)
      const link = document.createElement('a')
      link.href = href
      link.download =
        attachmentName(response.headers['content-disposition']) ?? `${resource.label}.${format}`
      link.click()
      // Revoking right after click can cancel the download in some browsers.
      setTimeout(() => URL.revokeObjectURL(href), 60_000)
    } catch (error) {
      const body = axios.isAxiosError(error) ? error.response?.data : null
      const message = body instanceof Blob ? serverMessage(await body.text().catch(() => '')) : null
      setExportFailure(message ?? t('تعذر تصدير النتائج. حاول مجدداً.'))
    } finally {
      setExporting(false)
    }
  }
  const refresh = useCallback(() => router.visit(url, { preserveScroll: true }), [url])
  // Records open in a dialog over this list, which stays mounted (#31); modified clicks
  // (new tab, new window) keep the link's own behavior.
  const overlay = useCallback(
    (event: MouseEvent, id: string, mode: 'show' | 'edit') => {
      if (!plainClick(event)) return
      event.preventDefault()
      void openRecord(resource.name, id, mode)
    },
    [resource.name]
  )
  const toggle = useCallback(
    (id: string, value: boolean) => setSelected((current) => toggleSelection(current, id, value)),
    []
  )
  const currentQuery = (): SavedViewQuery => {
    const view: SavedViewQuery = {}
    const text = query.get('search')
    if (text) view.search = text
    if (sort) {
      view.sort = sort
      view.direction = direction
    }
    const saved: Record<string, unknown> = {}
    for (const field of activeFilters) saved[field.key] = toSavedFilter(filters[field.key])
    // Saved views store operator objects too (ADR 046); older type declarations list scalars.
    if (Object.keys(saved).length) view.filters = saved as SavedViewQuery['filters']
    return view
  }
  const applyView = (view: SavedView) => {
    const next = new URLSearchParams()
    if (view.query.search) next.set('search', view.query.search)
    if (view.query.sort) {
      next.set('sort', view.query.sort)
      next.set('direction', view.query.direction ?? 'asc')
    }
    for (const [key, value] of Object.entries(view.query.filters ?? {}))
      writeFilter(next, key, fromSavedFilter(value))
    setSearch(view.query.search ?? '')
    go(next)
  }
  const allState = selectionState(selected, loadedIds)
  const chosen = loadedIds.filter((id) => selected.has(id))
  return (
    <section
      ref={section}
      aria-label={t('قائمة {resource}', { resource: resource.label })}
      // overflow-clip keeps the rounded corners without becoming a scroll container, so the
      // header sticks to the workspace scroller (#109).
      className="min-w-0 overflow-clip rounded-xl border border-border bg-card shadow-[0_2px_10px_color-mix(in_oklab,var(--foreground)_2%,transparent)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 border-b px-5 py-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-sm font-semibold">
            {/* The page heading names the resource; no label in an idafa slot here (#110). */}
            {trashed ? t('المحذوفات') : t('السجلات')}
          </h2>
          <Badge variant="secondary" className="font-normal tabular-nums">
            {t('المعروض: {count}', { count: rows.length })}
          </Badge>
          <span className="text-xs text-muted-foreground">
            {result.meta.nextCursor === null
              ? t('ضمن نطاقك: {records}', { records: recordCount(rows.length, t) })
              : total === undefined
                ? t('حسب نطاق صلاحياتك')
                : total < EXACT_COUNT_LIMIT
                  ? t('ضمن نطاقك: {records}', { records: recordCount(total, t) })
                  : t('ضمن نطاقك: {records} تقريبًا', { records: recordCount(total, t) })}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {description.trash && (
            <Button variant="outline" size="sm" asChild>
              <Link
                href={trashed ? `/resources/${resource.name}` : `/resources/${resource.name}/trash`}
              >
                {trashed ? <ListChecks size={15} /> : <Trash2 size={15} />}
                {trashed ? t('السجلات النشطة') : t('المحذوفات')}
              </Link>
            </Button>
          )}
          {!trashed && description.exportable !== false && (
            <DropdownMenu dir="rtl">
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" disabled={!rows.length || exporting}>
                  {exporting ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <Download size={15} />
                  )}
                  {exporting ? t('جارٍ التصدير...') : t('تصدير النتائج')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void exportResults('xlsx')}>
                  <FileSpreadsheet size={15} />
                  {t('ملف Excel (xlsx)')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void exportResults('csv')}>
                  <FileText size={15} />
                  {t('ملف CSV')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      {exportFailure && (
        <div className="border-b px-5 py-3">
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              {exportFailure}
              <Button variant="ghost" size="sm" onClick={() => setExportFailure('')}>
                {t('إغلاق')}
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      )}
      {/* Saved views belong to the active list; «المحذوفات» has none. A resource offers them
          unless it declares features without `savedViews` (ADR 063). */}
      {!trashed &&
        (!resource.features || resource.features.includes('savedViews')) &&
        (resource.searchable || filterable.length > 0) && (
        <SavedViewsBar
          resource={resource}
          views={savedViews}
          current={currentQuery}
          onApply={applyView}
          onChanged={refresh}
          onFailure={setFailure}
        />
      )}
      {(resource.searchable || filterable.length > 0 || relatedField) && (
        <div className="grid gap-3 border-b px-5 py-4">
          {(resource.searchable || filterable.length > 0) && (
            <div className="flex flex-wrap items-center gap-3">
              {resource.searchable && (
                <form
                  role="search"
                  className="relative w-full max-w-sm"
                  onSubmit={(event) => {
                    event.preventDefault()
                    navigate({ search })
                  }}
                >
                  <Search
                    className="pointer-events-none absolute start-3 top-2.5 text-muted-foreground"
                    size={16}
                  />
                  <Input
                    aria-label={t('البحث في {field}', { field: resource.label })}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={t('ابحث في السجلات...')}
                    className="h-9 bg-background/60 ps-10 text-xs"
                  />
                </form>
              )}
              {filterable.length > 0 && (
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  <SlidersHorizontal size={15} />
                  {t('تصفية')}
                </span>
              )}
              {filterable.map((field) => (
                <FilterControl
                  key={field.key}
                  resource={resource.name}
                  field={field}
                  filter={filters[field.key]}
                  options={lookups[field.key]}
                  related={related[field.key]}
                  labels={labels.current[field.key]}
                  onRemember={remember(field.key)}
                  onApply={(filter) => applyFilter(field.key, filter)}
                />
              ))}
            </div>
          )}
          {(activeFilters.length > 0 || relatedField) && (
            <ul aria-label={t('التصفية المطبقة')} className="flex flex-wrap items-center gap-2">
              {relatedField && relatedKey && (
                <li>
                  <Badge
                    variant="secondary"
                    className="h-7 gap-1.5 ps-3 pe-1.5 text-xs font-normal"
                  >
                    <span className="font-medium">{label(relatedField.label)}:</span>
                    <span className="max-w-[260px] truncate">
                      {relationText(
                        related[relatedField.key]?.find((row) => String(row.id) === relatedId),
                        relatedId,
                        `#${relatedId}`
                      )}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('إزالة تصفية {field}', { field: label(relatedField.label) })}
                      className="rounded-full text-muted-foreground"
                      onClick={() => {
                        const next = new URLSearchParams(query)
                        next.delete(relatedKey)
                        go(next)
                      }}
                    >
                      <X size={13} />
                    </Button>
                  </Badge>
                </li>
              )}
              {activeFilters.map((field) => (
                <li key={field.key}>
                  <Badge
                    variant="secondary"
                    className="h-7 gap-1.5 ps-3 pe-1.5 text-xs font-normal"
                  >
                    <span className="font-medium">{label(field.label)}:</span>
                    <span className="max-w-[260px] truncate">
                      {describeFilter(filters[field.key], valueLabel(field), t)}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('إزالة تصفية {field}', {
                        field: label(field.label),
                      })}
                      className="rounded-full text-muted-foreground"
                      onClick={() => applyFilter(field.key, null)}
                    >
                      <X size={13} />
                    </Button>
                  </Badge>
                </li>
              ))}
              <li>
                <Button variant="ghost" size="xs" onClick={clearFilters}>
                  <X size={14} />
                  {t('مسح التصفية')}
                </Button>
              </li>
            </ul>
          )}
          {queryFailure && (
            <Alert variant="destructive">
              <AlertDescription>{queryFailure}</AlertDescription>
            </Alert>
          )}
        </div>
      )}
      {selectable && (
        <BulkBar
          resource={resource.name}
          actions={bulkActions}
          selected={chosen}
          rows={result.data}
          requireCancelReason={resource.requireCancelReason}
          onClear={() => setSelected(new Set())}
          onDone={(outcome) => {
            // Refused rows stay selected so they can be reviewed or retried.
            const failed = new Set(outcome.failed.map((entry) => String(entry.id)))
            setSelected((current) => new Set([...current].filter((id) => failed.has(id))))
            refresh()
          }}
        />
      )}
      <InfiniteScroll
        ref={(instance) => {
          scroller.current = instance
        }}
        data="result"
        manual
        onlyNext
        preserveUrl
        params={{
          data: { limit: PAGE_SIZE },
          onBefore: () => {
            setFailure('')
          },
          onHttpException: () => {
            setFailure(t('تعذر تحميل السجلات التالية. أعد المحاولة.'))
            return false
          },
          onNetworkError: () => {
            setFailure(t('تعذر الاتصال بالخادم. تحقق من الاتصال ثم أعد المحاولة.'))
            return false
          },
        }}
        next={({ fetch, loading, hasMore }) => (
          <div className="flex flex-wrap items-center justify-center gap-4 border-t px-5 py-3 text-xs text-muted-foreground">
            {failure && (
              <p role="alert" className="text-destructive">
                {failure}
              </p>
            )}
            {loading ? (
              <span role="status" className="inline-flex items-center gap-2">
                <Loader2 size={14} className="animate-spin" />
                {t('جارٍ تحميل المزيد...')}
              </span>
            ) : hasMore ? (
              <Button variant="ghost" size="sm" onClick={fetch}>
                {t('تحميل المزيد')}
              </Button>
            ) : (
              <span>{rows.length ? t('نهاية السجلات') : ''}</span>
            )}
          </div>
        )}
      >
        <div
          ref={container}
          data-slot="table-scroll"
          data-overflowing={overflowing ? '' : undefined}
          // No scroller of its own: horizontal scrolling only when the columns do not fit (#109).
          // Table's Scroll Area viewport stays visible while they fit, so the header sticks to
          // the page's scroller; once they overflow it scrolls sideways with the theme's thin
          // bar instead of the browser's (ADR 055, #177), and the actions column pins to it.
          className={
            overflowing
              ? undefined
              : '[&>[data-slot=table-container]>[data-slot=scroll-area-viewport]]:overflow-visible!'
          }
        >
          <Table
            ref={tableElement}
            className="text-start"
            aria-rowcount={rows.length + 1}
            aria-label={resource.label}
          >
            <TableHeader className="sticky top-0 z-10 bg-muted text-xs">
              <TableRow className="hover:bg-transparent">
                {selectable && (
                  <TableHead scope="col" className="h-11 w-10 ps-5 pe-1 text-muted-foreground">
                    <Checkbox
                      aria-label={t('تحديد كل السجلات المعروضة')}
                      checked={allState}
                      disabled={!rows.length}
                      onCheckedChange={(value) =>
                        setSelected(value === true ? new Set(loadedIds) : new Set())
                      }
                    />
                  </TableHead>
                )}
                {fields.map((field) => (
                  <TableHead
                    key={field.key}
                    scope="col"
                    className="h-11 px-5 text-muted-foreground"
                    aria-sort={
                      sort === field.key
                        ? direction === 'desc'
                          ? 'descending'
                          : 'ascending'
                        : undefined
                    }
                  >
                    {field.sortable ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="-mx-2 font-medium text-muted-foreground hover:text-foreground"
                        onClick={() =>
                          navigate({
                            sort: field.key,
                            direction: sort === field.key && direction === 'asc' ? 'desc' : 'asc',
                          })
                        }
                      >
                        {label(field.label)}
                        {sort === field.key ? (
                          direction === 'desc' ? (
                            <ArrowDown size={12} />
                          ) : (
                            <ArrowUp size={12} />
                          )
                        ) : (
                          <ArrowDownUp size={12} className="opacity-60" />
                        )}
                      </Button>
                    ) : (
                      label(field.label)
                    )}
                  </TableHead>
                ))}
                <TableHead
                  scope="col"
                  className={`h-11 border-s bg-muted px-5 text-muted-foreground ${overflowing ? pinned : ''}`}
                >
                  {t('الإجراءات')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody ref={body}>
              {before > 0 && (
                <TableRow aria-hidden="true" className="border-0 hover:bg-transparent">
                  <TableCell colSpan={columns} className="p-0" style={{ height: before }} />
                </TableRow>
              )}
              {items.map(({ index }) => {
                const row = rows[index].original
                const id = String(row.id)
                return (
                  <DataTableRow
                    key={id}
                    row={row}
                    index={index}
                    resource={resource}
                    fields={fields}
                    related={related}
                    lookups={lookups}
                    permissions={permissions[id] ?? noPermissions}
                    selectable={selectable}
                    checked={selected.has(id)}
                    highlighted={highlighted === id}
                    overflowing={overflowing}
                    trashed={trashed}
                    measure={virtualized ? virtual.measureElement : undefined}
                    onToggle={toggle}
                    onOpen={overlay}
                    onDone={refresh}
                  />
                )
              })}
              {after > 0 && (
                <TableRow aria-hidden="true" className="border-0 hover:bg-transparent">
                  <TableCell colSpan={columns} className="p-0" style={{ height: after }} />
                </TableRow>
              )}
              {!rows.length && (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={columns} className="py-16 text-center whitespace-normal">
                    {trashed ? (
                      <Trash2
                        className="mx-auto mb-3 text-muted-foreground"
                        size={30}
                        strokeWidth={1.3}
                      />
                    ) : (
                      <Inbox
                        className="mx-auto mb-3 text-muted-foreground"
                        size={30}
                        strokeWidth={1.3}
                      />
                    )}
                    <p className="text-sm font-medium">
                      {trashed && !query.get('search') && !activeFilters.length
                        ? t('لا توجد سجلات محذوفة')
                        : t('لا توجد سجلات مطابقة')}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {query.get('search') || activeFilters.length
                        ? t('غيّر البحث أو التصفية لعرض سجلات أخرى.')
                        : trashed
                          ? t('تظهر هنا السجلات المحذوفة ضمن نطاقك لتستعيدها.')
                          : t('لم تُضف سجلات ضمن نطاقك بعد.')}
                    </p>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
        <div ref={sentinel} aria-hidden="true" />
      </InfiniteScroll>
    </section>
  )
})

/**
 * One row of the list, memoised: it renders when its record, permissions, selection or
 * highlight change, never because the page did (#104).
 */
const DataTableRow = memo(function DataTableRow({
  row,
  index,
  resource,
  fields,
  related,
  lookups,
  permissions,
  selectable,
  checked,
  highlighted,
  overflowing,
  trashed,
  measure,
  onToggle,
  onOpen,
  onDone,
}: {
  row: SerializedRecord
  index: number
  resource: ResourceDescription
  fields: ResourceField[]
  related: ResourceList['related']
  lookups: LookupOptions
  permissions: RecordPermissions
  selectable: boolean
  checked: boolean
  highlighted: boolean
  overflowing: boolean
  trashed: boolean
  /** The virtualizer's measure, while the list is virtualized. */
  measure?: (node: HTMLTableRowElement | null) => void
  onToggle: (id: string, selected: boolean) => void
  onOpen: (event: MouseEvent, id: string, mode: 'show' | 'edit') => void
  onDone: () => void
}) {
  const { t } = useListText()
  const id = String(row.id)
  // The row's title as users know it (#110), quoted where a sentence names it (#120).
  const title = typeof row._title === 'string' && row._title ? row._title : null
  const name = title ? `«${title}»` : t('السجل {id}', { id })
  return (
    <TableRow
      ref={measure}
      data-index={index}
      data-row-id={id}
      data-created={highlighted ? '' : undefined}
      aria-rowindex={index + 2}
      aria-selected={selectable ? checked : undefined}
      data-state={checked ? 'selected' : undefined}
      className={`group duration-700 hover:bg-background ${highlighted ? 'bg-primary/10' : ''}`}
      style={{ height: ROW_HEIGHT }}
    >
      {selectable && (
        <TableCell className="w-10 ps-5 pe-1">
          <Checkbox
            aria-label={t('تحديد {record}', { record: name })}
            checked={checked}
            onCheckedChange={(value) => onToggle(id, value === true)}
          />
        </TableCell>
      )}
      {fields.map((field) => (
        <Cell key={field.key} field={field} row={row} related={related} lookups={lookups} />
      ))}
      {/* Pinned at the inline end, with a shadow, only while the columns overflow. */}
      <TableCell
        className={`border-s bg-card px-5 text-xs group-data-[state=selected]:bg-muted group-hover:bg-background ${overflowing ? pinned : ''}`}
      >
        <span className="inline-flex items-center gap-1">
          {trashed ? (
            // Restore is authorized by the delete rule on the deleted record (ADR 046).
            (permissions as Record<string, boolean | undefined>).restore === true && (
              <RestoreAction
                resource={resource.name}
                id={id}
                version={row.version ?? undefined}
                label={name}
                onDone={onDone}
              />
            )
          ) : (
            <>
              <Button variant="ghost" size="sm" asChild>
                <Link
                  href={`/resources/${resource.name}/${id}`}
                  aria-label={t('عرض {record}', { record: name })}
                  // Fetched on hover or focus, so the details open complete.
                  onPointerEnter={() => prefetchRecord(resource.name, id, 'show')}
                  onFocus={() => prefetchRecord(resource.name, id, 'show')}
                  onClick={(event) => onOpen(event, id, 'show')}
                >
                  {t('عرض')}
                </Link>
              </Button>
              <Can permissions={permissions} action="update">
                <Button variant="ghost" size="sm" asChild>
                  <Link
                    href={`/resources/${resource.name}/${id}/edit`}
                    aria-label={t('تعديل {record}', { record: name })}
                    onPointerEnter={() => prefetchRecord(resource.name, id, 'edit')}
                    onFocus={() => prefetchRecord(resource.name, id, 'edit')}
                    onClick={(event) => onOpen(event, id, 'edit')}
                  >
                    {t('تعديل')}
                  </Link>
                </Button>
              </Can>
              <ResourceActions
                resource={resource.name}
                id={id}
                version={row.version ?? undefined}
                permissions={permissions}
                requireReason={resource.requireCancelReason}
                label={title ?? t('السجل {id}', { id })}
                size="sm"
                variant="ghost"
                onDone={onDone}
                t={t}
              />
            </>
          )}
        </span>
      </TableCell>
    </TableRow>
  )
})

/** Presets over the same query keys the list already accepts; AdulaJS validates every one. */
function SavedViewsBar({
  resource,
  views,
  current,
  onApply,
  onChanged,
  onFailure,
}: {
  resource: ResourceDescription
  views: SavedView[]
  current: () => SavedViewQuery
  onApply: (view: SavedView) => void
  onChanged: () => void
  onFailure: (message: string) => void
}) {
  const { t } = useListText()
  const [naming, setNaming] = useState(false)
  // A new key on every opening, so the dialog starts from an empty draft.
  const [opening, setOpening] = useState(0)
  const [busy, setBusy] = useState(false)
  const base = `/resources/${resource.name}/views`
  const remove = async (view: SavedView) => {
    setBusy(true)
    onFailure('')
    try {
      await axios.delete(`${base}/${view.id}`, {
        headers: { Accept: 'application/json' },
        withXSRFToken: true,
      })
      onChanged()
    } catch {
      onFailure(t('تعذر حذف العرض.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-5 py-3">
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <Bookmark size={15} />
        {t('العروض المحفوظة')}
      </span>
      {views.length === 0 && (
        <span className="text-xs text-muted-foreground">{t('لا عروض بعد')}</span>
      )}
      {views.map((view) => (
        <span
          key={view.id}
          className="flex items-center gap-1 rounded-full border border-border bg-background/60 ps-1 pe-3"
        >
          <Button
            variant="ghost"
            size="xs"
            className="rounded-full"
            onClick={() => onApply(view)}
          >
            {view.name}
            {!view.own && <span className="text-muted-foreground"> · {t('مشترك')}</span>}
          </Button>
          {view.own && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="rounded-full"
              aria-label={t('حذف العرض {name}', { name: view.name })}
              disabled={busy}
              onClick={() => remove(view)}
            >
              <X aria-hidden />
            </Button>
          )}
        </span>
      ))}
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setOpening((count) => count + 1)
          setNaming(true)
        }}
      >
        <BookmarkPlus size={14} />
        {t('حفظ العرض الحالي')}
      </Button>
      <SaveViewDialog
        key={opening}
        open={naming}
        onOpenChange={setNaming}
        base={base}
        canShare={resource.canShareViews === true}
        views={views}
        current={current}
        onSaved={() => {
          setNaming(false)
          onChanged()
        }}
      />
    </div>
  )
}

type AudienceOption = { id: number; label: string }
type AudienceOptions = { roles: AudienceOption[]; units: AudienceOption[] }

/**
 * «حفظ العرض الحالي» (#147, ADR 065): the view's name and, for an actor who holds `share`
 * on the resource (`canShareViews`), «مشترك» with the roles and units it reaches. The options
 * load from GET …/views/audience the first time the view is marked shared.
 *
 * Saving under the name of one of the author's own views replaces it. Typing that name loads
 * the view's sharing and audience into the dialog, and the audience is sent only when the
 * author changed the pickers or the view becomes shared: left out, the server keeps the stored
 * audience, so re-saving a view never opens it to every reader by accident.
 */
function SaveViewDialog({
  open,
  onOpenChange,
  base,
  canShare,
  views,
  current,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  base: string
  canShare: boolean
  views: SavedView[]
  current: () => SavedViewQuery
  onSaved: () => void
}) {
  const { t } = useListText()
  const [name, setName] = useState('')
  const [shared, setShared] = useState(false)
  const [roles, setRoles] = useState<number[]>([])
  const [units, setUnits] = useState<number[]>([])
  // The author's own view the typed name replaces, and whether the pickers were changed since.
  const [replaced, setReplaced] = useState<SavedView | null>(null)
  const [audienceChanged, setAudienceChanged] = useState(false)
  const rename = (next: string) => {
    setName(next)
    const match = views.find((view) => view.own && view.name === next.trim()) ?? null
    if (match?.id === replaced?.id) return
    setReplaced(match)
    setAudienceChanged(false)
    if (!match && !replaced) return
    setShared(canShare && (match?.shared ?? false))
    setRoles(match?.audience?.roles ?? [])
    setUnits(match?.audience?.units ?? [])
  }
  const changeRoles = (next: number[]) => {
    setRoles(next)
    setAudienceChanged(true)
  }
  const changeUnits = (next: number[]) => {
    setUnits(next)
    setAudienceChanged(true)
  }
  const [options, setOptions] = useState<AudienceOptions | null>(null)
  const [optionsFailure, setOptionsFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const requested = useRef(false)
  useEffect(() => {
    if (!shared || requested.current) return
    requested.current = true
    axios
      .get<{ data: { roles: { id: number; name: string }[]; units: { id: number; path: string }[] } }>(
        `${base}/audience`,
        { headers: { Accept: 'application/json' } }
      )
      .then((response) =>
        setOptions({
          roles: response.data.data.roles.map((role) => ({ id: role.id, label: role.name })),
          units: response.data.data.units.map((unit) => ({ id: unit.id, label: unit.path })),
        })
      )
      .catch(() => setOptionsFailure(t('تعذر تحميل الأدوار والوحدات.')))
  }, [shared, base, t])
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const audience =
        roles.length || units.length
          ? { roles: roles.length ? roles : null, units: units.length ? units : null }
          : null
      // Left out, the server keeps a shared view's stored audience (ADR 065 §7).
      const sendAudience = shared && (audienceChanged || !replaced?.shared)
      await axios.post(
        base,
        { name, query: current(), shared, ...(sendAudience ? { audience } : {}) },
        { headers: { Accept: 'application/json' }, withXSRFToken: true }
      )
      onSaved()
    } catch (caught) {
      setError(
        axios.isAxiosError(caught) && caught.response?.data?.error?.message
          ? String(caught.response.data.error.message)
          : t('تعذر حفظ العرض.')
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog mode="edit" open={open} onOpenChange={onOpenChange} value={{ name, shared, roles, units }}>
      <LongDialogContent
        width="lg"
        title={t('حفظ العرض الحالي')}
        description={t('يحفظ البحث والتصفية والترتيب الحالي باسم تعود إليه من العروض المحفوظة.')}
        footer={
          <>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t('إلغاء')}
              </Button>
            </DialogClose>
            <Button type="submit" form="saved-view-form" disabled={busy || !name.trim()}>
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              {t('حفظ العرض')}
            </Button>
          </>
        }
      >
        <form id="saved-view-form" className="space-y-5" onSubmit={save}>
          <div className="space-y-2">
            <Label htmlFor="saved-view-name">{t('اسم العرض')}</Label>
            <Input
              id="saved-view-name"
              value={name}
              autoFocus
              required
              maxLength={60}
              onChange={(event) => rename(event.target.value)}
            />
          </div>
          {canShare && (
            <div className="space-y-4 rounded-lg border p-4">
              <div className="flex items-start gap-3">
                <Checkbox
                  id="saved-view-shared"
                  checked={shared}
                  onCheckedChange={(value) => setShared(value === true)}
                  className="mt-0.5"
                />
                <div className="grid gap-1">
                  <Label htmlFor="saved-view-shared">{t('مشترك')}</Label>
                  <p className="text-xs text-muted-foreground">
                    {t('يظهر العرض لزملائك في قائمة العروض المحفوظة.')}
                  </p>
                </div>
              </div>
              {shared && (
                <div className="grid gap-4">
                  {optionsFailure ? (
                    <p role="alert" className="text-xs text-destructive">
                      {optionsFailure}
                    </p>
                  ) : (
                    <>
                      <AudiencePicker
                        id="saved-view-roles"
                        label={t('الأدوار')}
                        placeholder={t('اختر الأدوار')}
                        search={t('ابحث في الأدوار')}
                        options={options?.roles ?? null}
                        values={roles}
                        onChange={changeRoles}
                      />
                      <AudiencePicker
                        id="saved-view-units"
                        label={t('الوحدات')}
                        placeholder={t('اختر الوحدات')}
                        search={t('ابحث في الوحدات')}
                        options={options?.units ?? null}
                        values={units}
                        onChange={changeUnits}
                      />
                    </>
                  )}
                  {roles.length === 0 && units.length === 0 ? (
                    <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                      {t(
                        'إذا تركت القائمتين فارغتين، فسيظهر العرض لكل من يملك صلاحية الاطلاع على هذه السجلات.'
                      )}
                    </p>
                  ) : roles.length > 0 && units.length > 0 ? (
                    <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                      {t(
                        'يظهر العرض لمن يحمل أحد الأدوار المختارة ويعمل في إحدى الوحدات المختارة.'
                      )}
                    </p>
                  ) : null}
                </div>
              )}
            </div>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </p>
          )}
        </form>
      </LongDialogContent>
    </Dialog>
  )
}

/** A searchable multi-select of audience roles or units; chosen entries show as removable badges. */
function AudiencePicker({
  id,
  label,
  placeholder,
  search,
  options,
  values,
  onChange,
}: {
  id: string
  label: string
  placeholder: string
  search: string
  /** Null while the options load. */
  options: AudienceOption[] | null
  values: number[]
  onChange: (values: number[]) => void
}) {
  const { t } = useListText()
  const [open, setOpen] = useState(false)
  const labelOf = new Map((options ?? []).map((option) => [option.id, option.label]))
  const toggle = (value: number) =>
    onChange(
      values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value]
    )
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            aria-label={label}
            disabled={options === null}
            className="w-full justify-between font-normal"
          >
            <span className={values.length ? '' : 'text-muted-foreground'}>
              {options === null
                ? t('جارٍ تحميل الخيارات…')
                : values.length
                  ? t('المختار: {count}', { count: values.length })
                  : placeholder}
            </span>
            <ChevronsUpDown className="opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
          <Command filter={foldedFilter}>
            <CommandInput placeholder={search} aria-label={search} />
            <CommandList className="max-h-56">
              <CommandEmpty>{t('لا توجد خيارات مطابقة')}</CommandEmpty>
              <CommandGroup>
                {(options ?? []).map((option) => {
                  const on = values.includes(option.id)
                  return (
                    <CommandItem
                      key={option.id}
                      value={`${option.label} ${option.id}`}
                      aria-checked={on}
                      onSelect={() => toggle(option.id)}
                    >
                      <Checkbox
                        checked={on}
                        tabIndex={-1}
                        aria-hidden
                        className="pointer-events-none"
                      />
                      {/* A long unit path wraps: its last part, the unit itself, stays readable. */}
                      <bdi dir="auto" className="min-w-0 wrap-anywhere">
                        {option.label}
                      </bdi>
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {values.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {values.map((value) => {
            const text = labelOf.get(value) ?? `#${value}`
            return (
              // A unit's path can be longer than the dialog: the badge wraps instead of widening it.
              <Badge
                key={value}
                variant="secondary"
                className="max-w-full shrink gap-1 pe-1 font-normal whitespace-normal"
              >
                <bdi dir="auto" className="min-w-0 wrap-anywhere">
                  {text}
                </bdi>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="rounded-full"
                  aria-label={t('إزالة {name}', { name: text })}
                  onClick={() => toggle(value)}
                >
                  <X aria-hidden />
                </Button>
              </Badge>
            )
          })}
        </div>
      )}
    </div>
  )
}

function Cell({
  field,
  row,
  related,
  lookups,
}: {
  field: ResourceField
  row: SerializedRecord
  related: ResourceList['related']
  lookups: LookupOptions
}) {
  const { calendar, t, locale } = useListText()
  const text = displayValue(field, row, related, lookups, calendar, t, locale)
  const numeric = ['money', 'integer', 'decimal', 'percent', 'date', 'datetime'].includes(
    field.type
  )
  const person = relatedUser(field, row, related)
  return (
    <TableCell className="px-5 py-2 whitespace-normal" title={text}>
      {field.type === 'boolean' && row[field.key] !== null && row[field.key] !== undefined ? (
        <Badge variant={row[field.key] ? 'default' : 'secondary'}>{text}</Badge>
      ) : person ? (
        // One picture per cell, beside the name it decorates (ADR 050).
        <span className="inline-flex items-center gap-1.5">
          <UserAvatar user={person} size="xs" />
          <bdi dir="auto" className="line-clamp-2 max-w-md break-words">
            {text}
          </bdi>
        </span>
      ) : (
        // The cell keeps the page direction; the value is isolated so «-3» and «12-3-ABC» read
        // in their own order (#113), and text wraps to two lines instead of forcing width (#109).
        <bdi
          dir={numeric ? 'ltr' : 'auto'}
          className={`line-clamp-2 max-w-md break-words ${numeric ? 'tabular-nums' : ''}`}
        >
          {text}
        </bdi>
      )}
    </TableCell>
  )
}
