import type { ReactElement } from 'react'
import { Head } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { Building2, UsersRound } from 'lucide-react'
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
import { openRecord, plainClick, prefetchRecord } from '~/components/ui/resource-surface'
import { RecordOverlayDialog } from '~/components/ui/resource-page'
import { calendarDisplay } from '~/components/ui/calendar_date'
import { useUiPreferences } from '~/components/ui/ui-preferences'

/** Employee id → last day of the approved leave that covers today. */
type Props = { employees: ResourceList; onLeave: Record<string, string> }

const HEAD = 'h-11 px-5 text-muted-foreground'
const CELL = 'px-5 py-2'

/**
 * «التشغيل»: the employees the viewer may see, one section per facility. Each employee opens
 * in the record dialog over the page, where the employee's leaves show (ADR 060). «في
 * إجازة» comes from approved leaves the viewer may read; nothing of it is stored.
 */
export default function Operations({ employees, onLeave }: Props) {
  const { calendar } = useUiPreferences()
  const people = new Map(
    (employees.related.person ?? []).map((row) => [String(row.id), String(row.fullName ?? '')])
  )
  const facilities = new Map(
    (employees.related.facility ?? []).map((row) => [String(row.id), String(row._title ?? '')])
  )
  const groups = new Map<string, typeof employees.data>()
  for (const row of employees.data) {
    const key = String(row.facility ?? '')
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  const sections = [...groups].sort(([a], [b]) =>
    (facilities.get(a) ?? '').localeCompare(facilities.get(b) ?? '', 'ar')
  )
  return (
    <>
      <Head title="التشغيل" />
      <div className="mb-8">
        <h1 className="text-3xl font-semibold tracking-tight">التشغيل</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          الموظفون في كل منشأة ضمن نطاقك، ومن منهم في إجازة معتمدة اليوم.
        </p>
      </div>
      <div className="space-y-6">
        {sections.map(([facility, rows]) => (
          <section
            key={facility}
            aria-label={facilities.get(facility) || 'بلا منشأة'}
            className="min-w-0 overflow-clip rounded-xl border border-border bg-card"
          >
            <div className="flex flex-wrap items-center gap-3 border-b px-5 py-4">
              <Building2 size={16} className="text-muted-foreground" aria-hidden />
              <h2 className="text-sm font-semibold">
                <bdi dir="auto">{facilities.get(facility) || 'بلا منشأة'}</bdi>
              </h2>
              <Badge variant="secondary" className="font-normal tabular-nums">
                الموظفون: {rows.length}
              </Badge>
            </div>
            <Table>
              <TableHeader className="bg-muted text-xs">
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col" className={HEAD}>
                    الموظف
                  </TableHead>
                  <TableHead scope="col" className={HEAD}>
                    الرقم الوظيفي
                  </TableHead>
                  <TableHead scope="col" className={HEAD}>
                    المسمى الوظيفي
                  </TableHead>
                  <TableHead scope="col" className={HEAD}>
                    الحالة اليوم
                  </TableHead>
                  <TableHead scope="col" className={HEAD}>
                    <span className="sr-only">الإجراءات</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const id = String(row.id)
                  return (
                    <TableRow key={id}>
                      <TableCell className={`${CELL} font-medium whitespace-normal`}>
                        <bdi dir="auto">{people.get(String(row.person)) || '—'}</bdi>
                      </TableCell>
                      <TableCell className={CELL}>
                        <bdi className="tabular-nums">{String(row.employeeNo ?? '—')}</bdi>
                      </TableCell>
                      <TableCell className={CELL}>
                        <bdi dir="auto">{String(row.jobTitle ?? '—')}</bdi>
                      </TableCell>
                      <TableCell className={CELL}>
                        {onLeave[id] ? (
                          <Badge
                            variant="outline"
                            className="border-warning/30 bg-warning/10 text-warning"
                          >
                            في إجازة حتى {calendarDisplay(onLeave[id], calendar)}
                          </Badge>
                        ) : (
                          <Badge variant="outline">على رأس العمل</Badge>
                        )}
                      </TableCell>
                      <TableCell className={`${CELL} text-xs`}>
                        <Button variant="ghost" size="sm" asChild>
                          <Link
                            href={`/resources/employees/${id}`}
                            aria-label={`عرض الموظف ${people.get(String(row.person)) ?? id}`}
                            onPointerEnter={() => prefetchRecord('employees', id, 'show')}
                            onFocus={() => prefetchRecord('employees', id, 'show')}
                            onClick={(event) => {
                              if (!plainClick(event)) return
                              event.preventDefault()
                              void openRecord('employees', id, 'show')
                            }}
                          >
                            عرض
                          </Link>
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </section>
        ))}
        {!sections.length && (
          <div className="rounded-xl border border-border bg-card py-16 text-center">
            <UsersRound
              className="mx-auto mb-3 text-muted-foreground"
              size={30}
              strokeWidth={1.3}
              aria-hidden
            />
            <p className="text-sm font-medium">لا يوجد موظفون ضمن نطاقك بعد</p>
          </div>
        )}
      </div>
      <RecordOverlayDialog />
    </>
  )
}

Operations.layout = (page: ReactElement) => <Workspace>{page}</Workspace>
