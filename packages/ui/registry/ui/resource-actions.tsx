import { useId, useState } from 'react'
import { router } from '@inertiajs/react'
import axios from 'axios'
import { toast } from 'sonner'
import type { RecordPermissions } from 'adula'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { Can } from '~/components/ui/can'
import { Label } from '~/components/ui/label'
import { Textarea } from '~/components/ui/textarea'
import { arabicText, useMessages, type Translate } from '~/components/ui/messages'

export type TransitionAction = 'delete' | 'submit' | 'cancel' | 'amend'
export const transitionLabels: Record<TransitionAction, string> = {
  delete: 'حذف السجل',
  submit: 'اعتماد المستند',
  cancel: 'إلغاء الاعتماد',
  amend: 'تعديل بالنسخ',
}
/** Accessible names that name the record: «حذف ORD-000012», never «حذف السجل السجل 12» (#110). */
const namedLabels: Record<TransitionAction, (record: string, t: Translate) => string> = {
  delete: (record, t) => t('حذف {record}', { record }),
  submit: (record, t) => t('اعتماد {record}', { record }),
  cancel: (record, t) => t('إلغاء اعتماد {record}', { record }),
  amend: (record, t) => t('تعديل {record} بالنسخ', { record }),
}
const descriptions: Record<TransitionAction, string> = {
  // Deleting is soft: the record moves to «المحذوفات», where whoever deletes may restore it.
  delete: 'سيُنقل السجل إلى «المحذوفات»، ويمكن استعادته منها.',
  submit: 'بعد الاعتماد لا يمكن تعديل المستند أو بنوده.',
  cancel: 'سيُعاد المستند إلى حالة الإلغاء ولن يُحتسب.',
  amend: 'تُنشأ مسودة جديدة منسوخة من هذا المستند الملغي مع بنوده، ويبقى الأصل كما هو.',
}
const successes: Record<TransitionAction, string> = {
  delete: 'تم حذف السجل',
  submit: 'تم اعتماد المستند',
  cancel: 'تم إلغاء الاعتماد',
  amend: 'تم تعديل بالنسخ',
}

/** Pass the component's `t` so the built-in messages follow the interface language. */
export function failureMessage(error: unknown, fallback: string, t: Translate = arabicText) {
  if (!axios.isAxiosError(error)) return t('تعذر الاتصال بالخادم. حاول مجدداً.')
  if (error.response?.status === 409 && error.response.data?.error?.code === 'E_VERSION_CONFLICT')
    return t('تغير السجل منذ فتحه. أعد تحميل الصفحة قبل المتابعة.')
  return error.response?.data?.error?.message ?? fallback
}

export function isConflict(error: unknown) {
  return axios.isAxiosError(error) && error.response?.status === 409
}

type ResourceActionsProps = {
  resource: string
  id: number | string
  version?: unknown
  permissions: RecordPermissions
  label?: string
  /** Cancelling needs a reason (ResourceDescription.requireCancelReason, #135). */
  requireReason?: boolean
  size?: 'default' | 'sm'
  variant?: 'outline' | 'ghost'
  onDone?: (action: TransitionAction) => void
  /**
   * The interface text, from a parent that already has it (a list row, #104): the actions then
   * do not read the page, so a page change alone does not render them again.
   */
  t?: Translate
}

/** Version travels with every transition so a stale page cannot delete or approve a changed record. */
export function ResourceActions(props: ResourceActionsProps) {
  return props.t ? (
    <TransitionActions {...props} t={props.t} />
  ) : (
    <ResourceActionsWithMessages {...props} />
  )
}

function ResourceActionsWithMessages(props: ResourceActionsProps) {
  const { t } = useMessages()
  return <TransitionActions {...props} t={t} />
}

function TransitionActions({
  resource,
  id,
  version,
  permissions,
  label,
  requireReason = false,
  size = 'default',
  variant = 'outline',
  onDone,
  t,
}: ResourceActionsProps & { t: Translate }) {
  const [pending, setPending] = useState<TransitionAction | null>(null)
  // The confirmation dialog mounts at the first action and stays for its closing animation: a
  // list renders these actions on every row, and a closed dialog still follows the page (#104).
  const [asked, setAsked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [conflict, setConflict] = useState(false)
  // Why a document is cancelled; a resource may require it (Resource.cancel, #135).
  const [reason, setReason] = useState('')
  // A refusal of the reason itself, shown under its box (422 on the `reason` field).
  const [reasonError, setReasonError] = useState('')
  const reasonId = useId()
  const base = `/resources/${resource}/${id}`
  // «تراجع» restores the record just deleted, then shows the page as it now is.
  const undoDelete = async () => {
    try {
      await axios.post(
        `${base}/restore`,
        {},
        { headers: { Accept: 'application/json' }, withXSRFToken: true }
      )
      toast.success(t('تمت استعادة السجل'))
      router.reload()
    } catch (error) {
      toast.error(failureMessage(error, t('تعذر التراجع عن الحذف. استعد السجل من «المحذوفات».'), t))
    }
  }
  const execute = async () => {
    if (!pending) return
    setBusy(true)
    setFailure('')
    setReasonError('')
    try {
      const response = await axios.request({
        method: pending === 'delete' ? 'delete' : 'post',
        url: pending === 'delete' ? base : `${base}/${pending}`,
        data: {
          ...(version === undefined ? {} : { version }),
          ...(pending === 'cancel' && reason.trim() ? { reason: reason.trim() } : {}),
        },
        headers: { Accept: 'application/json' },
        withXSRFToken: true,
      })
      const done = pending
      if (done === 'delete')
        toast.success(t(successes.delete), {
          action: {
            label: t('تراجع'),
            onClick: () => void undoDelete(),
          },
        })
      else toast.success(t(successes[done]))
      setPending(null)
      // The amended copy is a new draft; continue editing it.
      if (done === 'amend') router.visit(`/resources/${resource}/${response.data.data.id}/edit`)
      else if (onDone) onDone(done)
      else if (done === 'delete') router.visit(`/resources/${resource}`)
      else router.reload()
    } catch (error) {
      const fieldErrors =
        axios.isAxiosError(error) && Array.isArray(error.response?.data?.errors)
          ? (error.response.data.errors as { field?: string; message: string }[])
          : []
      const refusedReason = fieldErrors.find((entry) => entry.field === 'reason')
      if (refusedReason) {
        setReasonError(refusedReason.message)
        return
      }
      setConflict(isConflict(error))
      setFailure(
        failureMessage(error, t('تعذر تنفيذ الإجراء. تحقق من صلاحياتك وحاول مجدداً.'), t)
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {(['submit', 'cancel', 'amend', 'delete'] as const).map((action) => (
        <Can key={action} permissions={permissions} action={action}>
          <Button
            type="button"
            variant={variant}
            size={size}
            className={action === 'delete' ? 'text-destructive' : undefined}
            aria-label={label ? namedLabels[action](label, t) : undefined}
            onClick={() => {
              setAsked(true)
              setPending(action)
              setReason('')
              setReasonError('')
              setFailure('')
              setConflict(false)
            }}
          >
            {t(transitionLabels[action])}
          </Button>
        </Can>
      ))}
      {asked && (
        <Dialog open={pending !== null} onOpenChange={(open) => !open && !busy && setPending(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{pending ? t(transitionLabels[pending]) : ''}</DialogTitle>
              <DialogDescription>
                {pending ? t(descriptions[pending]) : ''}
                {label ? ` (${label})` : ''}
              </DialogDescription>
            </DialogHeader>
            {pending === 'cancel' && (
              <div className="grid gap-2">
                {/* The marker stays outside the label so the box's accessible name is the label alone. */}
                <div className="flex items-center gap-1">
                  <Label htmlFor={reasonId}>{t('سبب الإلغاء')}</Label>
                  {requireReason ? (
                    <span className="text-destructive" aria-hidden="true">
                      *
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">({t('اختياري')})</span>
                  )}
                </div>
                <Textarea
                  id={reasonId}
                  value={reason}
                  rows={3}
                  maxLength={2000}
                  disabled={busy}
                  aria-required={requireReason || undefined}
                  aria-invalid={reasonError ? true : undefined}
                  aria-describedby={reasonError ? `${reasonId}-error` : undefined}
                  onChange={(event) => {
                    setReason(event.target.value)
                    setReasonError('')
                  }}
                />
                {reasonError && (
                  <p role="alert" id={`${reasonId}-error`} className="text-sm text-destructive">
                    {reasonError}
                  </p>
                )}
              </div>
            )}
            {failure && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-3 text-sm text-destructive"
              >
                {failure}
                {conflict && (
                  <Button type="button" variant="outline" size="sm" onClick={() => router.reload()}>
                    {t('إعادة التحميل')}
                  </Button>
                )}
              </div>
            )}
            <DialogFooter>
              {/* Closing through the dialog asks before dropping a typed reason. */}
              <DialogClose asChild>
                <Button type="button" variant="outline" disabled={busy}>
                  {t('تراجع')}
                </Button>
              </DialogClose>
              <Button
                type="button"
                variant={pending === 'delete' ? 'destructive' : 'default'}
                disabled={busy || conflict}
                onClick={() => void execute()}
              >
                {busy ? t('جارٍ التنفيذ...') : t('تأكيد')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
