import { useState } from 'react'
import { router } from '@inertiajs/react'
import axios from 'axios'
import { toast } from 'sonner'
import { FilePlus2, Pencil } from 'lucide-react'
import type { RecordPermissions, ResourceEditor, ResourceField, SerializedRecord } from 'adula'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Dialog } from '~/components/ui/dialog'
import { LongDialogContent } from '~/components/ui/long-dialog'
import { ResourceForm } from '~/components/ui/resource-form'
import { ResourceValue } from '~/components/ui/resource-value'
import { failureMessage } from '~/components/ui/resource-actions'
import { useMessages } from '~/components/ui/messages'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs'

/** One application's profile of a unit (ADR 057 §2) or of a person (ADR 058 §7). */
export type ProfileTab = {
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
type FormView = { title: string; editor: ResourceEditor; permissions: RecordPermissions }

/**
 * One tab per profile the reader may view, each created and edited in a dialog over the page.
 * `defaults` names the unit or the person a new profile belongs to; `subject` completes the
 * empty-state sentences («لهذه الوحدة», «لهذا الشخص»).
 */
export function ProfileTabs({
  profiles,
  defaults,
  subject,
}: {
  profiles: ProfileTab[]
  defaults: Record<string, number>
  subject: string
}) {
  const { label } = useMessages()
  const [form, setForm] = useState<FormView | null>(null)
  const open = async (entry: ProfileTab, mode: 'create' | 'edit') => {
    const endpoint =
      mode === 'create'
        ? `/resources/${entry.resource}/create/view`
        : `/resources/${entry.resource}/${String(entry.profile?.data.id)}/view`
    try {
      const response = await axios.get<{
        view: { editor: ResourceEditor; permissions: RecordPermissions }
      }>(endpoint, {
        params: mode === 'create' ? { defaults } : { mode: 'edit' },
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
  return (
    <>
      {profiles.length === 0 ? (
        <p className="mt-6 text-sm text-muted-foreground">لا توجد ملفات {subject} تستطيع عرضها.</p>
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
                      ? `لم يُنشأ ملف ${subject} بعد.`
                      : `لا يوجد ملف ${subject} تستطيع عرضه.`}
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
