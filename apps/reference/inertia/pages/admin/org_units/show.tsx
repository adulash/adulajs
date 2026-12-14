import { useState, type ReactElement } from 'react'
import { Head, router } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import axios from 'axios'
import { toast } from 'sonner'
import { ArrowRight, FilePlus2, Pencil } from 'lucide-react'
import type {
  OrgUnitNode,
  RecordPermissions,
  ResourceEditor,
  ResourceField,
  SerializedRecord,
} from 'adula'
import Workspace from '~/layouts/workspace'
import { AdminHeader } from '~/components/admin-nav'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Dialog } from '~/components/ui/dialog'
import { LongDialogContent } from '~/components/ui/long-dialog'
import { ResourceForm } from '~/components/ui/resource-form'
import { ResourceValue } from '~/components/ui/resource-value'
import { failureMessage } from '~/components/ui/resource-actions'
import { useMessages } from '~/components/ui/messages'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs'

type Profile = {
  resource: string
  label: string
  recordLabel: string | null
  fields: ResourceField[]
  profile: {
    data: SerializedRecord
    related: Record<string, SerializedRecord[]>
    canUpdate: boolean
  } | null
  canCreate: boolean
}
type Props = {
  unit: OrgUnitNode
  parent: { id: number; name: string } | null
  typeLabel: string
  profiles: Profile[]
}
type FormView = { title: string; editor: ResourceEditor; permissions: RecordPermissions }

/**
 * The unit page (ADR 057 §2): the unit's own facts, then one tab per application profile the
 * reader may view. A profile is created and edited in a dialog over the page.
 */
export default function OrgUnitShow({ unit, parent, typeLabel, profiles }: Props) {
  const { label } = useMessages()
  const [form, setForm] = useState<FormView | null>(null)
  const open = async (entry: Profile, mode: 'create' | 'edit') => {
    const endpoint =
      mode === 'create'
        ? `/resources/${entry.resource}/create/view`
        : `/resources/${entry.resource}/${String(entry.profile?.data.id)}/view`
    try {
      const response = await axios.get<{
        view: { editor: ResourceEditor; permissions: RecordPermissions }
      }>(endpoint, {
        params: mode === 'create' ? { defaults: { orgUnitId: unit.id } } : { mode: 'edit' },
        headers: { Accept: 'application/json' },
      })
      const noun = entry.recordLabel ?? entry.label
      setForm({
        title: mode === 'create' ? `إنشاء ${noun}` : `تعديل ${noun}`,
        editor: response.data.view.editor,
        permissions: response.data.view.permissions,
      })
    } catch (error) {
      toast.error(failureMessage(error, 'تعذر فتح النموذج'))
    }
  }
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
    { label: 'تتبع', value: parent?.name ?? 'جذر الهيكل' },
    { label: 'الأعضاء', value: `${unit.members} عضو` },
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
      {profiles.length === 0 ? (
        <p className="mt-6 text-sm text-muted-foreground">لا توجد ملفات لهذه الوحدة تستطيع عرضها.</p>
      ) : (
        <Tabs defaultValue={profiles[0].resource} className="mt-6">
          <TabsList>
            {profiles.map((entry) => (
              <TabsTrigger key={entry.resource} value={entry.resource}>
                {entry.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {profiles.map((entry) => (
            <TabsContent key={entry.resource} value={entry.resource}>
              <section aria-label={entry.label} className="rounded-xl border bg-card">
                <div className="flex flex-wrap items-center gap-3 border-b px-6 py-3">
                  <h2 className="text-sm font-semibold">{entry.label}</h2>
                  {!entry.profile && <Badge variant="outline">لم يُنشأ بعد</Badge>}
                  <div className="ms-auto">
                    {entry.profile?.canUpdate && (
                      <Button variant="ghost" size="sm" onClick={() => void open(entry, 'edit')}>
                        <Pencil size={15} />
                        تعديل
                      </Button>
                    )}
                    {entry.canCreate && (
                      <Button size="sm" onClick={() => void open(entry, 'create')}>
                        <FilePlus2 size={15} />
                        إنشاء الملف
                      </Button>
                    )}
                  </div>
                </div>
                {entry.profile ? (
                  <dl className="grid gap-x-6 gap-y-4 p-6 sm:grid-cols-2 lg:grid-cols-3">
                    {entry.fields
                      .filter((field) => field.key in entry.profile!.data)
                      .map((field) => (
                        <div key={field.key} className="min-w-0 space-y-1">
                          <dt className="text-xs text-muted-foreground">{label(field.label)}</dt>
                          <dd className="text-sm">
                            <ResourceValue
                              field={field}
                              row={entry.profile!.data}
                              related={entry.profile!.related}
                            />
                          </dd>
                        </div>
                      ))}
                  </dl>
                ) : (
                  <p className="p-6 text-sm text-muted-foreground">
                    {entry.canCreate
                      ? 'لم يُنشأ ملف لهذه الوحدة بعد.'
                      : 'لا يوجد ملف لهذه الوحدة تستطيع عرضه.'}
                  </p>
                )}
              </section>
            </TabsContent>
          ))}
        </Tabs>
      )}
      <Dialog open={form !== null} onOpenChange={(next) => !next && setForm(null)}>
        {form && (
          <LongDialogContent title={form.title}>
            <ResourceForm
              key={`${form.editor.name}:${form.editor.record?.id ?? 'new'}`}
              editor={form.editor}
              permissions={form.permissions}
              onCancel={() => setForm(null)}
              onSaved={() => {
                setForm(null)
                router.reload()
              }}
            />
          </LongDialogContent>
        )}
      </Dialog>
    </>
  )
}

OrgUnitShow.layout = (page: ReactElement) => <Workspace>{page}</Workspace>
