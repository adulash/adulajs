import type { ReactElement } from 'react'
import { Head } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { CalendarClock, Plus } from 'lucide-react'
import type { ResourceList } from 'adula'
import Workspace from '~/layouts/workspace'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'
import { calendarDisplay } from '~/components/ui/calendar_date'
import { useUiPreferences } from '~/components/ui/ui-preferences'
import {
  openCreate,
  openRecord,
  plainClick,
  prefetchRecord,
} from '~/components/ui/resource-surface'
import { RecordOverlayDialog } from '~/components/ui/resource-page'

type Props = { result: ResourceList; canCreate: boolean }

/** Today as YYYY-MM-DD in UTC, the form the date fields store. */
const today = () => new Date().toISOString().slice(0, 10)

const HEAD = 'h-11 px-5 text-muted-foreground'
const CELL = 'px-5 py-2'

/**
 * The review state, in the colours the workflow deadlines use (SlaBadge): overdue is
 * destructive, due today is the warning tint, a later review is outlined.
 */
function ReviewState({ date }: { date: unknown }) {
  if (typeof date !== 'string') return <span className="text-muted-foreground">بلا موعد</span>
  if (date < today()) return <Badge variant="destructive">متأخرة</Badge>
  if (date === today())
    return (
      <Badge variant="outline" className="border-warning/30 bg-warning/10 text-warning">
        حان موعدها
      </Badge>
    )
  return <Badge variant="outline">مجدولة</Badge>
}

/**
 * «مواعيد المراجعة»: the designed page of the suppliers application (#217), its first tab.
 * Each evaluation opens in its record dialog over the page («عرض», as in the generic list);
 * a new one opens the create dialog. Records come from ResourceService.list, so only the
 * evaluations the viewer may see appear, the latest 50.
 */
export default function SupplierReviews({ result, canCreate }: Props) {
  const { calendar } = useUiPreferences()
  const suppliers = new Map(
    (result.related.supplierId ?? []).map((row) => [String(row.id), String(row._title ?? '')])
  )
  const date = (value: unknown) =>
    typeof value === 'string' ? calendarDisplay(value, calendar) : '—'
  return (
    <>
      <Head title="مواعيد المراجعة" />
      <div className="mb-8 flex flex-wrap items-start justify-between gap-5">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">مواعيد المراجعة</h1>
          <p className="mt-3 text-sm text-muted-foreground">
            أحدث التقييمات، وموعد المراجعة التالية في كل تقييم.
          </p>
        </div>
        {canCreate && (
          <Button asChild>
            <Link
              href="/resources/supplier_evaluations/create"
              onClick={(event) => {
                if (!plainClick(event)) return
                event.preventDefault()
                void openCreate('supplier_evaluations')
              }}
            >
              <Plus size={16} />
              إضافة تقييم مورد
            </Link>
          </Button>
        )}
      </div>
      <section
        aria-label="تقييمات الموردين"
        className="min-w-0 overflow-clip rounded-xl border border-border bg-card shadow-[0_2px_10px_color-mix(in_oklab,var(--foreground)_2%,transparent)]"
      >
        <div className="flex flex-wrap items-center gap-3 border-b px-5 py-4">
          <h2 className="text-sm font-semibold">التقييمات</h2>
          <Badge variant="secondary" className="font-normal tabular-nums">
            المعروض: {result.data.length}
          </Badge>
          <span className="text-xs text-muted-foreground">أحدث 50 تقييمًا ضمن نطاقك</span>
        </div>
        <Table>
          <TableHeader className="bg-muted text-xs">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col" className={HEAD}>
                المورد
              </TableHead>
              <TableHead scope="col" className={HEAD}>
                تاريخ التقييم
              </TableHead>
              <TableHead scope="col" className={HEAD}>
                موعد المراجعة التالية
              </TableHead>
              <TableHead scope="col" className={HEAD}>
                الحالة
              </TableHead>
              <TableHead scope="col" className={HEAD}>
                <span className="sr-only">الإجراءات</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.data.map((row) => {
              const id = String(row.id)
              return (
                <TableRow key={id}>
                  <TableCell className={`${CELL} font-medium whitespace-normal`}>
                    <bdi dir="auto">{suppliers.get(String(row.supplierId)) || '—'}</bdi>
                  </TableCell>
                  <TableCell className={CELL}>
                    <bdi className="tabular-nums">{date(row.evaluatedOn)}</bdi>
                  </TableCell>
                  <TableCell className={CELL}>
                    <bdi className="tabular-nums">{date(row.nextReviewOn)}</bdi>
                  </TableCell>
                  <TableCell className={CELL}>
                    <ReviewState date={row.nextReviewOn} />
                  </TableCell>
                  <TableCell className={`${CELL} text-xs`}>
                    <Button variant="ghost" size="sm" asChild>
                      <Link
                        href={`/resources/supplier_evaluations/${id}`}
                        aria-label={`عرض السجل ${id}`}
                        onPointerEnter={() => prefetchRecord('supplier_evaluations', id, 'show')}
                        onFocus={() => prefetchRecord('supplier_evaluations', id, 'show')}
                        onClick={(event) => {
                          if (!plainClick(event)) return
                          event.preventDefault()
                          void openRecord('supplier_evaluations', id, 'show')
                        }}
                      >
                        عرض
                      </Link>
                    </Button>
                  </TableCell>
                </TableRow>
              )
            })}
            {!result.data.length && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={5} className="py-16 text-center whitespace-normal">
                  <CalendarClock
                    className="mx-auto mb-3 text-muted-foreground"
                    size={30}
                    strokeWidth={1.3}
                    aria-hidden
                  />
                  <p className="text-sm font-medium">لا توجد تقييمات ضمن نطاقك بعد</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    تظهر هنا التقييمات بعد إضافتها، مع موعد المراجعة التالية في كل تقييم.
                  </p>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </section>
      <RecordOverlayDialog />
    </>
  )
}

SupplierReviews.layout = (page: ReactElement) => <Workspace>{page}</Workspace>
