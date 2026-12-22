import { useCallback, useEffect, useRef, useState } from 'react'
import axios from 'axios'
import { ListChecks, Plus } from 'lucide-react'
import type { Assignment, MentionCandidate } from 'adula'
import { Badge } from '~/components/ui/badge'
import { UserAvatar } from '~/components/ui/user-avatar'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import { Textarea } from '~/components/ui/textarea'
import { Dialog, DialogClose } from '~/components/ui/dialog'
import { LongDialogContent } from '~/components/ui/long-dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import { formatDate } from '~/components/ui/resource-value'
import { useUiPreferences } from '~/components/ui/ui-preferences'

const json = { headers: { Accept: 'application/json' }, withXSRFToken: true }
/** Colleagues the assignee list asks for: the most `/mentions` returns (#124). */
const CANDIDATE_LIMIT = 25
const statusLabel: Record<Assignment['status'], string> = {
  open: 'مفتوحة',
  done: 'منجزة',
  cancelled: 'ملغاة',
}

/**
 * Tasks assigned on one record, with an assignment dialog for users who may update it.
 * `initial`, read by the server with the record, renders the list on its first frame with no
 * request (#103); without it the list loads itself.
 */
export function RecordAssignments({
  resource,
  id,
  canAssign,
  initial,
  onChange,
}: {
  resource: string
  id: number | string
  canAssign: boolean
  initial?: Assignment[]
  // Called with the fresh summary after this section changed it, so the page or dialog keeps
  // it for Back/Forward, which render from history without a request.
  onChange?: (rows: Assignment[]) => void
}) {
  const { calendar } = useUiPreferences()
  const base = `/resources/${resource}/${id}`
  const [rows, setRows] = useState<Assignment[] | null>(initial ?? null)
  // A newer view of the same record (after an action) brings a newer list.
  const [seed, setSeed] = useState(initial)
  if (seed !== initial) {
    setSeed(initial)
    if (initial) setRows(initial)
  }
  const preloaded = initial !== undefined
  const [open, setOpen] = useState(false)
  const [people, setPeople] = useState<MentionCandidate[]>([])
  const [assigneeId, setAssigneeId] = useState('')
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [dueOn, setDueOn] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const changed = useRef(onChange)
  useEffect(() => {
    changed.current = onChange
  })
  const load = useCallback(async (after = false) => {
    try {
      const response = await axios.get<{ data: Assignment[] }>(`${base}/assignments`, json)
      setRows(response.data.data)
      if (after) changed.current?.(response.data.data)
    } catch {
      setRows([])
    }
  }, [base])
  useEffect(() => {
    if (!preloaded) void load()
  }, [load, preloaded])
  useEffect(() => {
    if (!open) return
    // Each opening starts from an empty draft, so «إغلاق دون حفظ» really discards it.
    setAssigneeId('')
    setTitle('')
    setNote('')
    setDueOn('')
    setError('')
    axios
      .get<{ data: MentionCandidate[] }>(`${base}/mentions`, {
        ...json,
        params: { limit: CANDIDATE_LIMIT },
      })
      .then((response) => setPeople(response.data.data))
      .catch(() => setPeople([]))
  }, [open, base])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await axios.post(
        `${base}/assignments`,
        { assigneeId: Number(assigneeId), title, note, dueOn },
        json
      )
      setOpen(false)
      await load(true)
    } catch (caught) {
      setError(
        axios.isAxiosError(caught) && caught.response?.data?.error?.message
          ? String(caught.response.data.error.message)
          : 'تعذر إسناد المهمة.'
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="المهام المسندة" className="rounded-xl border bg-card">
      <div className="flex items-center gap-2 border-b px-7 py-4">
        <ListChecks size={16} className="text-muted-foreground" />
        <h2 className="text-sm font-semibold">المهام المسندة</h2>
        {canAssign && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ms-auto"
            onClick={() => setOpen(true)}
          >
            <Plus size={14} />
            إسناد مهمة
          </Button>
        )}
      </div>
      {rows === null ? (
        <p role="status" className="px-7 py-5 text-xs text-muted-foreground">
          جارٍ تحميل المهام…
        </p>
      ) : rows.length === 0 ? (
        <p className="px-7 py-5 text-xs text-muted-foreground">لا مهام على هذا السجل.</p>
      ) : (
        <ul className="divide-y">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 px-7 py-3 text-sm"
            >
              <span className="font-medium">{row.title}</span>
              <Badge variant={row.status === 'open' ? 'default' : 'secondary'}>
                {statusLabel[row.status]}
              </Badge>
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <UserAvatar
                  user={{ id: row.assigneeId, name: row.assigneeName, avatarUrl: row.assigneeAvatarUrl }}
                  size="xs"
                />
                المكلف: {row.assigneeName ?? `#${row.assigneeId}`}
              </span>
              {row.dueOn && (
                <span className="text-xs text-muted-foreground">
                  الاستحقاق <bdi className="tabular-nums">{formatDate(row.dueOn, calendar)}</bdi>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <Dialog
        mode="edit"
        open={open}
        onOpenChange={setOpen}
        value={{ assigneeId, title, note, dueOn }}
      >
        <LongDialogContent
          dir="rtl"
          width="lg"
          title="إسناد مهمة"
          description="تظهر المهمة في «مهامي» لدى المكلف، ويُشعَر بها فوراً."
          footer={
            <>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  إلغاء
                </Button>
              </DialogClose>
              <Button
                type="submit"
                form="assignment-form"
                disabled={busy || !assigneeId || !title.trim()}
              >
                إسناد
              </Button>
            </>
          }
        >
          <form
            id="assignment-form"
            className="space-y-4"
            onSubmit={submit}
            // Closing asks first only when a value differs from the empty draft it opened with.
          >
            <div className="space-y-2">
              <Label htmlFor="assignment-assignee">المكلف</Label>
              <Select value={assigneeId} onValueChange={setAssigneeId}>
                <SelectTrigger id="assignment-assignee" aria-label="المكلف" className="w-full">
                  {/* The chosen colleague by name only; the detail stays in the list. */}
                  <SelectValue placeholder="اختر زميلاً يملك صلاحية العرض">
                    {people.find((person) => String(person.id) === assigneeId)?.name}
                  </SelectValue>
                </SelectTrigger>
                {/* As wide as the field, so a long detail truncates instead of widening it. */}
                <SelectContent position="popper" className="w-(--radix-select-trigger-width)">
                  {people.map((person) => (
                    <SelectItem
                      key={person.id}
                      value={String(person.id)}
                      className="*:[span]:last:min-w-0"
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">{person.name}</span>
                        {person.detail && (
                          <span className="truncate text-xs text-muted-foreground">
                            {person.detail}
                          </span>
                        )}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {people.length >= CANDIDATE_LIMIT && (
                <p className="text-xs text-muted-foreground">
                  يظهر أول {CANDIDATE_LIMIT} زميلاً ممن يملكون صلاحية العرض.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="assignment-title">عنوان المهمة</Label>
              <Input
                id="assignment-title"
                value={title}
                maxLength={200}
                required
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="assignment-due">تاريخ الاستحقاق</Label>
              <Input
                id="assignment-due"
                type="date"
                value={dueOn}
                onChange={(event) => setDueOn(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="assignment-note">ملاحظة</Label>
              <Textarea
                id="assignment-note"
                value={note}
                maxLength={2000}
                onChange={(event) => setNote(event.target.value)}
              />
            </div>
            {error && (
              <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            )}
          </form>
        </LongDialogContent>
      </Dialog>
    </section>
  )
}
