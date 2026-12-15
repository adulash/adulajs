import { type ReactElement } from 'react'
import { Head } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { ArrowRight } from 'lucide-react'
import type { OrgUnitNode } from 'adula'
import Workspace from '~/layouts/workspace'
import { AdminHeader } from '~/components/admin-nav'
import { Button } from '~/components/ui/button'
import { ProfileTabs, type ProfileTab } from '~/components/profile-tabs'
import { memberCount } from '~/components/member_count'

type Props = {
  unit: OrgUnitNode
  parent: { id: number; name: string } | null
  typeLabel: string
  profiles: ProfileTab[]
}

/**
 * The unit page (ADR 057 §2): the unit's own facts, then one tab per application profile the
 * reader may view. A profile is created and edited in a dialog over the page.
 */
export default function OrgUnitShow({ unit, parent, typeLabel, profiles }: Props) {
  const facts = [
    { label: 'النوع', value: typeLabel },
    {
      label: 'الرمز',
      value: unit.code ? (
        <span className="font-mono" dir="ltr">
          {unit.code}
        </span>
      ) : (
        <span className="text-muted-foreground">—</span>
      ),
    },
    { label: 'الوحدة الأم', value: parent?.name ?? 'جذر الهيكل' },
    { label: 'الأعضاء', value: memberCount(unit.members) },
  ]
  return (
    <>
      <Head title={unit.name} />
      <AdminHeader title={unit.name} description="وحدة في الهيكل التنظيمي وملفاتها لدى التطبيقات.">
        <Button asChild variant="outline">
          <Link href="/admin/org-units">
            <ArrowRight size={16} />
            الهيكل التنظيمي
          </Link>
        </Button>
      </AdminHeader>
      <section aria-label="بيانات الوحدة" className="rounded-xl border bg-card">
        <dl className="grid gap-x-6 gap-y-4 p-6 sm:grid-cols-2 lg:grid-cols-4">
          {facts.map((fact) => (
            <div key={fact.label} className="min-w-0 space-y-1">
              <dt className="text-xs text-muted-foreground">{fact.label}</dt>
              <dd className="text-sm font-medium">{fact.value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <ProfileTabs profiles={profiles} defaults={{ orgUnitId: unit.id }} subject="لهذه الوحدة" />
    </>
  )
}

OrgUnitShow.layout = (page: ReactElement) => <Workspace>{page}</Workspace>
