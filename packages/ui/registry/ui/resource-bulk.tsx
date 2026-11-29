import { useEffect, useId, useState } from 'react'
import axios from 'axios'
import { toast } from 'sonner'
import { CircleAlert, CircleCheck, X } from 'lucide-react'
import type { SerializedRecord } from 'adula'
import { Alert, AlertDescription, AlertTitle } from '~/components/ui/alert'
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
import { LongDialogContent } from '~/components/ui/long-dialog'
import { Label } from '~/components/ui/label'
import { Textarea } from '~/components/ui/textarea'
import { failureMessage } from '~/components/ui/resource-actions'
import { documentCount, recordCount, useMessages } from '~/components/ui/messages'
import { relationLabel } from '~/components/ui/resource-value'
import { BULK_LIMIT, bulkPayload } from '~/components/ui/list_query'

/** An action offered by `GET /resources/:name/bulk` (the server's BulkActionOption). */
export type BulkAction = {
  key: string
  label?: string | null
  confirm?: string | null
  builtIn?: boolean
  /** `trash` actions (restore) belong to «المحذوفات»; `records` to the active list. */
  scope?: 'records' | 'trash'
  destructive?: boolean
}
export type BulkFailure = {
  id: number | string
  code?: string
  message: string
}
export type BulkResult = {
  succeeded: (number | string)[]
  failed: BulkFailure[]
}

const builtInLabels: Record<string, string> = {
  delete: 'حذف',
  restore: 'استعادة',
  submit: 'اعتماد',
  cancel: 'إلغاء المستند',
}
// `{records}`/`{documents}` are counted phrases («سجلان»، «11 سجلًا»), never «{count} سجل» (#110).
const builtInDescriptions: Record<string, string> = {
  delete: 'سيُحذف {records} من القوائم، وتبقى الاستعادة ممكنة من «المحذوفات».',
  restore: 'سيُستعاد {records} من «المحذوفات» إلى السجلات النشطة.',
  submit: 'سيُعتمد {documents}، ولا يمكن التعديل بعد الاعتماد.',
  cancel: 'سيُلغى الاعتماد. المحدد: {documents}. لا يُحتسب المستند الملغى.',
}

const asList = (data: unknown): BulkAction[] => {
  const list = Array.isArray(data) ? data : (data as { data?: unknown } | null)?.data
  return Array.isArray(list)
    ? list.filter(
        (entry): entry is BulkAction =>
          Boolean(entry) && typeof (entry as BulkAction).key === 'string'
      )
    : []
}

/** Whether an action belongs to the active list or to «المحذوفات». */
export function actionScope(action: BulkAction) {
  return action.scope ?? (action.key === 'restore' ? 'trash' : 'records')
}

/**
 * The bulk actions the actor may offer; refusals and failures mean none. `initial` comes with
 * the page props of the generic list (#108), so the selection column renders with the first rows;
 * pages that pass nothing load them from `GET /resources/:name/bulk`.
 */
export function useBulkActions(resource: string, enabled = true, initial?: BulkAction[]) {
  const given = initial === undefined ? undefined : asList(initial)
  // A new array holding the same actions (every page visit) is not a change.
  const seed = given === undefined ? null : JSON.stringify(given)
  const [actions, setActions] = useState<BulkAction[]>(() => (enabled ? (given ?? []) : []))
  useEffect(() => {
    let live = true
    if (!enabled) {
      setActions([])
      return
    }
    if (given) {
      setActions(given)
      return
    }
    axios
      .get(`/resources/${resource}/bulk`, {
        headers: { Accept: 'application/json' },
      })
      .then((response) => live && setActions(asList(response.data)))
      .catch(() => live && setActions([]))
    return () => {
      live = false
    }
  }, [resource, enabled, seed])
  return actions
}

/**
 * The sticky bar of a selection: one button per offered action, each confirmed in a Dialog
 * that then shows which rows succeeded and which were refused, with the server's message.
 */
export function BulkBar({
  resource,
  actions,
  selected,
  rows,
  requireCancelReason = false,
  onClear,
  onDone,
}: {
  resource: string
  actions: BulkAction[]
  selected: string[]
  rows: SerializedRecord[]
  /** Cancelling needs a reason (ResourceDescription.requireCancelReason, #135). */
  requireCancelReason?: boolean
  onClear: () => void
  onDone: (result: BulkResult) => void
}) {
  const { t } = useMessages()
  const [pending, setPending] = useState<BulkAction | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [result, setResult] = useState<BulkResult | null>(null)
  const [ids, setIds] = useState<string[]>([])
  // One cancel reason for every selected row; a refusal of it shows under its box (#135).
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState('')
  const reasonId = useId()
  const over = selected.length > BULK_LIMIT
  const name = (action: BulkAction) =>
    action.label ? action.label : t(builtInLabels[action.key] ?? action.key)
  const describe = (action: BulkAction, count: number) =>
    action.confirm
      ? action.confirm
      : builtInDescriptions[action.key]
        ? t(builtInDescriptions[action.key], {
            records: recordCount(count, t),
            documents: documentCount(count, t),
          })
        : t('سيُنفذ الإجراء «{action}». المحدد: {records}.', {
            action: name(action),
            records: recordCount(count, t),
          })
  const destructive = (action: BulkAction) => action.destructive ?? action.key === 'delete'
  const titles = new Map(rows.map((row) => [String(row.id), relationLabel(row, row.id)]))
  const execute = async () => {
    if (!pending) return
    setBusy(true)
    setFailure('')
    setReasonError('')
    try {
      const response = await axios.post<{ data: BulkResult }>(
        `/resources/${resource}/bulk`,
        {
          ...bulkPayload(pending.key, ids, rows),
          ...(pending.key === 'cancel' && reason.trim() ? { reason: reason.trim() } : {}),
        },
        { headers: { Accept: 'application/json' }, withXSRFToken: true }
      )
      const outcome = response.data.data
      setResult(outcome)
      if (!outcome.failed.length)
        toast.success(t('نُفذ الإجراء: {records}', { records: recordCount(outcome.succeeded.length, t) }))
    } catch (error) {
      const refusedReason =
        axios.isAxiosError(error) && Array.isArray(error.response?.data?.errors)
          ? (error.response.data.errors as { field?: string; message: string }[]).find(
              (entry) => entry.field === 'reason'
            )
          : undefined
      if (refusedReason) setReasonError(refusedReason.message)
      else
        setFailure(failureMessage(error, t('تعذر تنفيذ الإجراء. تحقق من صلاحياتك وحاول مجدداً.'), t))
    } finally {
      setBusy(false)
    }
  }
  // The list refreshes once the summary is closed: a refresh remounts the page, which would
  // otherwise dismiss the summary before it is read.
  const close = () => {
    if (busy) return
    if (result) onDone(result)
    setPending(null)
    setResult(null)
    setFailure('')
    setReason('')
    setReasonError('')
  }
  if (!selected.length && !pending) return null
  return (
    <>
      {selected.length > 0 && (
        <div
          role="region"
          aria-label={t('الإجراءات الجماعية')}
          className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b bg-accent px-5 py-2.5 text-sm"
        >
          <span className="font-medium tabular-nums">
            {t('تم تحديد {count}', { count: selected.length })}
          </span>
          <Button variant="ghost" size="xs" onClick={onClear}>
            <X size={13} />
            {t('إلغاء التحديد')}
          </Button>
          <span className="ms-auto flex flex-wrap items-center gap-2">
            {over && (
              <span className="text-xs text-destructive">
                {t('الحد الأقصى في كل مرة: {records}.', {
                  records: recordCount(BULK_LIMIT, t),
                })}
              </span>
            )}
            {actions.map((action) => (
              <Button
                key={action.key}
                type="button"
                size="sm"
                variant="outline"
                disabled={over}
                className={`h-8 bg-background ${destructive(action) ? 'text-destructive' : ''}`}
                onClick={() => {
                  setIds(selected)
                  setResult(null)
                  setFailure('')
                  setReason('')
                  setReasonError('')
                  setPending(action)
                }}
              >
                {name(action)}
              </Button>
            ))}
          </span>
        </div>
      )}
      <Dialog open={pending !== null} onOpenChange={(open) => !open && close()}>
        <LongDialogContent
          width="lg"
          title={pending ? name(pending) : ''}
          description={
            <>
              {pending ? describe(pending, ids.length) : ''}{' '}
              {!result && t('يُتحقق من صلاحيتك لكل سجل على حدة.')}
            </>
          }
          footer={
            result ? (
              <Button type="button" onClick={close}>
                {t('إغلاق')}
              </Button>
            ) : (
              <>
                <DialogClose asChild>
                  <Button type="button" variant="outline" disabled={busy}>
                    {t('إلغاء')}
                  </Button>
                </DialogClose>
                <Button
                  type="button"
                  variant={pending && destructive(pending) ? 'destructive' : 'default'}
                  disabled={busy}
                  onClick={() => void execute()}
                >
                  {busy ? t('جارٍ التنفيذ...') : t('تأكيد')}
                </Button>
              </>
            )
          }
        >
          {pending?.key === 'cancel' && !result && (
            <div className="grid gap-2">
              {/* The marker stays outside the label so the box's accessible name is the label alone. */}
              <div className="flex items-center gap-1">
                <Label htmlFor={reasonId}>{t('سبب الإلغاء')}</Label>
                {requireCancelReason ? (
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
                aria-required={requireCancelReason || undefined}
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
          {result && (
            <div className="grid gap-3">
              {result.succeeded.length > 0 && (
                <Alert>
                  <CircleCheck />
                  <AlertTitle>
                    {t('نُفذ الإجراء: {records}', {
                      records: recordCount(result.succeeded.length, t),
                    })}
                  </AlertTitle>
                </Alert>
              )}
              {result.failed.length > 0 && (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertTitle>
                    {t('تعذر التنفيذ: {records}', {
                      records: recordCount(result.failed.length, t),
                    })}
                  </AlertTitle>
                  <AlertDescription>
                    <ul className="w-full space-y-1 text-xs">
                      {result.failed.map((entry) => (
                        <li key={String(entry.id)}>
                          <span className="font-medium">
                            {titles.get(String(entry.id)) ?? `#${entry.id}`}
                          </span>{' '}
                          <span dir="ltr" className="tabular-nums">
                            (#{entry.id})
                          </span>
                          {t('، ')}
                          {entry.message}
                        </li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )}
          {failure && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}
        </LongDialogContent>
      </Dialog>
    </>
  )
}

/** «استعادة» of one deleted record, confirmed in a Dialog; restore is authorized by delete. */
export function RestoreAction({
  resource,
  id,
  version,
  label,
  onDone,
}: {
  resource: string
  id: string
  version?: unknown
  label: string
  onDone: () => void
}) {
  const { t } = useMessages()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const restore = async () => {
    setBusy(true)
    setFailure('')
    try {
      await axios.post(
        `/resources/${resource}/${id}/restore`,
        version === undefined || version === null ? {} : { version },
        { headers: { Accept: 'application/json' }, withXSRFToken: true }
      )
      toast.success(t('تمت استعادة السجل'))
      setOpen(false)
      onDone()
    } catch (error) {
      setFailure(failureMessage(error, t('تعذر استعادة السجل. تحقق من صلاحياتك وحاول مجدداً.'), t))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={t('استعادة {record}', { record: label })}
        onClick={() => {
          setFailure('')
          setOpen(true)
        }}
      >
        {t('استعادة')}
      </Button>
      <Dialog open={open} onOpenChange={(next) => !next && !busy && setOpen(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('استعادة السجل')}</DialogTitle>
            <DialogDescription>
              {t('سيعود {record} إلى السجلات النشطة ويظهر في القوائم.', {
                record: label,
              })}
            </DialogDescription>
          </DialogHeader>
          {failure && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              {t('تراجع')}
            </Button>
            <Button type="button" disabled={busy} onClick={() => void restore()}>
              {busy ? t('جارٍ التنفيذ...') : t('استعادة')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
