import { useCallback, useEffect, useRef, useState } from 'react'
import axios from 'axios'
import { AtSign, Bell, BellOff, MessageSquare, Pencil, Tag, Trash2, X } from 'lucide-react'
import type {
  FollowLevel,
  MentionCandidate,
  RecordCollaborationState,
  RecordFeature,
  ResourceDescription,
} from 'adula'
import { Badge } from '~/components/ui/badge'
import { UserAvatar } from '~/components/ui/user-avatar'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Textarea } from '~/components/ui/textarea'
import { Checkbox } from '~/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '~/components/ui/command'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs'
import { useUiPreferences } from '~/components/ui/ui-preferences'
import { useMessages } from '~/components/ui/messages'
import { formatDatetime } from '~/components/ui/resource-value'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'

const json = { headers: { Accept: 'application/json' }, withXSRFToken: true }

function failure(error: unknown, fallback: string) {
  return axios.isAxiosError(error) && error.response?.data?.error?.message
    ? String(error.response.data.error.message)
    : fallback
}

function shown(value: unknown) {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'نعم' : 'لا'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/**
 * Comments with mentions, following, tags and field history for one record.
 * The server re-authorizes the record on every request; this panel only renders
 * what the current user may read. `initial`, read by the server with the record, renders the
 * panel complete on its first frame with no request (#103); without it the panel loads itself.
 */
export function RecordCollaboration({
  resource,
  id,
  initial,
  onChange,
}: {
  resource: ResourceDescription
  id: number | string
  initial?: RecordCollaborationState
  // Called with the fresh summary after this section changed it, so the page or dialog keeps
  // it for Back/Forward, which render from history without a request.
  onChange?: (state: RecordCollaborationState) => void
}) {
  const { calendar } = useUiPreferences()
  const base = `/resources/${resource.name}/${id}`
  const [state, setState] = useState<RecordCollaborationState | null>(initial ?? null)
  // A newer view of the same record (after an action) brings a newer summary.
  const [seed, setSeed] = useState(initial)
  if (seed !== initial) {
    setSeed(initial)
    if (initial) setState(initial)
  }
  const preloaded = initial !== undefined
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [body, setBody] = useState('')
  const [mentions, setMentions] = useState<MentionCandidate[]>([])
  // The new comment's «تابع السجل» box; null follows the author's level (#126).
  const [followChoice, setFollowChoice] = useState<boolean | null>(null)
  const [editing, setEditing] = useState<{
    id: number
    body: string
    mentions: MentionCandidate[]
  } | null>(null)
  const [tagText, setTagText] = useState<string | null>(null)

  const changed = useRef(onChange)
  useEffect(() => {
    changed.current = onChange
  })
  const load = useCallback(async (after = false) => {
    try {
      const response = await axios.get<RecordCollaborationState>(`${base}/collaboration`, json)
      setState(response.data)
      if (after) changed.current?.(response.data)
    } catch (caught) {
      setError(failure(caught, 'تعذر تحميل التعليقات.'))
    }
  }, [base])
  useEffect(() => {
    if (!preloaded) void load()
  }, [load, preloaded])

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true)
    setError('')
    try {
      await action()
      await load(true)
      return true
    } catch (caught) {
      setError(failure(caught, fallback))
      return false
    } finally {
      setBusy(false)
    }
  }
  const { label } = useMessages()
  const fieldLabel = (key: string) => {
    const field = resource.fields.find((entry) => entry.key === key)
    return field ? label(field.label) : key
  }

  if (!state)
    return (
      <section aria-label="التعاون حول السجل" className="rounded-xl border bg-card p-7">
        <p className="text-xs text-muted-foreground" role="status">
          {error || 'جارٍ تحميل التعليقات…'}
        </p>
      </section>
    )

  // Only the parts the resource offers (ADR 063); older servers send no list: all of them.
  const panel = (feature: RecordFeature) => !state.features || state.features.includes(feature)
  // Unchecked after an explicit unfollow, so the author's comment respects it (#126).
  const followOnComment = followChoice ?? state.followLevel !== 'none'
  const followLevel: FollowLevel = state.followLevel ?? (state.following ? 'all' : 'none')

  const commentsTitle = `التعليقات (${state.comments.length})`
  const changesTitle = `سجل التغييرات (${state.changes.length})`
  const comments = (
    <>
      {state.comments.length === 0 && (
        <p className="text-xs text-muted-foreground">لا توجد تعليقات بعد.</p>
      )}
      <ol className="space-y-3">
        {state.comments.map((comment) => (
          <li key={comment.id} className="rounded-lg border px-4 py-3">
            <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <UserAvatar
                user={{
                  id: comment.authorId,
                  name: comment.authorName,
                  avatarUrl: comment.authorAvatarUrl,
                }}
                size="xs"
              />
              <span className="font-medium text-foreground">
                {comment.authorName ?? `مستخدم #${comment.authorId}`}
              </span>
              <time dateTime={comment.createdAt} className="tabular-nums">
                {formatDatetime(comment.createdAt, calendar)}
              </time>
              {comment.editedAt && <span>(معدّل)</span>}
              {comment.own && editing?.id !== comment.id && (
                <span className="ms-auto flex gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="تعديل التعليق"
                    onClick={() =>
                      setEditing({
                        id: comment.id,
                        body: comment.body,
                        mentions: comment.mentions,
                      })
                    }
                  >
                    <Pencil size={13} />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="حذف التعليق"
                    disabled={busy}
                    onClick={() =>
                      run(
                        () => axios.delete(`${base}/comments/${comment.id}`, json),
                        'تعذر حذف التعليق.'
                      )
                    }
                  >
                    <Trash2 size={13} />
                  </Button>
                </span>
              )}
            </div>
            {editing?.id === comment.id ? (
              <form
                className="space-y-2"
                onSubmit={async (event) => {
                  event.preventDefault()
                  if (
                    await run(
                      () =>
                        axios.patch(
                          `${base}/comments/${comment.id}`,
                          // The list replaces the comment's mentions; newly named users are
                          // notified (#125).
                          {
                            body: editing.body,
                            mentions: editing.mentions.map((user) => user.id),
                          },
                          json
                        ),
                      'تعذر تعديل التعليق.'
                    )
                  )
                    setEditing(null)
                }}
              >
                <Textarea
                  aria-label="نص التعليق المعدّل"
                  value={editing.body}
                  maxLength={5000}
                  onChange={(event) => setEditing({ ...editing, body: event.target.value })}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <MentionList
                    base={base}
                    users={editing.mentions}
                    onChange={(users) => setEditing({ ...editing, mentions: users })}
                  />
                  <span className="ms-auto flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setEditing(null)}
                    >
                      إلغاء
                    </Button>
                    <Button type="submit" size="sm" disabled={busy || !editing.body.trim()}>
                      حفظ
                    </Button>
                  </span>
                </div>
              </form>
            ) : (
              <p className="text-sm whitespace-pre-wrap break-words">{comment.body}</p>
            )}
            {comment.mentions.length > 0 && editing?.id !== comment.id && (
              <p className="mt-2 text-xs text-muted-foreground">
                إشارة إلى: {comment.mentions.map((user) => user.name).join('، ')}
              </p>
            )}
          </li>
        ))}
      </ol>
      {state.canComment && (
        <form
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault()
            if (
              await run(
                () =>
                  axios.post(
                    `${base}/comments`,
                    {
                      body,
                      mentions: mentions.map((user) => user.id),
                      ...(panel('follow') ? { follow: followOnComment } : {}),
                    },
                    json
                  ),
                'تعذر إضافة التعليق.'
              )
            ) {
              setBody('')
              setMentions([])
              setFollowChoice(null)
            }
          }}
        >
          <Textarea
            aria-label="تعليق جديد"
            placeholder="اكتب تعليقاً…"
            value={body}
            maxLength={5000}
            onChange={(event) => setBody(event.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <MentionList base={base} users={mentions} onChange={setMentions} />
            {panel('follow') && (
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Checkbox
                  checked={followOnComment}
                  onCheckedChange={(value) => setFollowChoice(value === true)}
                />
                تابع السجل
              </label>
            )}
            <Button type="submit" size="sm" className="ms-auto" disabled={busy || !body.trim()}>
              إضافة تعليق
            </Button>
          </div>
        </form>
      )}
    </>
  )
  const changes = (
    <>
      {state.changes.length === 0 ? (
        <p className="text-xs text-muted-foreground">لا توجد تغييرات مسجلة على الحقول.</p>
      ) : (
        <div>
          <Table className="min-w-[520px]">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">الحقل</TableHead>
                <TableHead scope="col">قبل</TableHead>
                <TableHead scope="col">بعد</TableHead>
                <TableHead scope="col">بواسطة</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {state.changes.map((change) => (
                <TableRow key={change.id}>
                  <TableCell className="font-medium">{fieldLabel(change.field)}</TableCell>
                  <TableCell className="whitespace-normal text-destructive line-through">
                    {shown(change.before)}
                  </TableCell>
                  <TableCell className="whitespace-normal text-success">
                    {shown(change.after)}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      {change.actorId && change.actorName ? (
                        <UserAvatar
                          user={{
                            id: change.actorId,
                            name: change.actorName,
                            avatarUrl: change.actorAvatarUrl,
                          }}
                          size="xs"
                        />
                      ) : null}
                      {change.actorName ?? '—'}
                    </span>{' '}
                    ·{' '}
                    <time dateTime={change.createdAt}>
                      {formatDatetime(change.createdAt, calendar)}
                    </time>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  )

  return (
    <section aria-label="التعاون حول السجل" className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-3 border-b px-7 py-4">
        <MessageSquare size={16} className="text-muted-foreground" />
        <h2 className="text-sm font-semibold">التعاون حول السجل</h2>
        {panel('follow') && (
          <>
            <span className="text-xs text-muted-foreground">{state.followers} متابع</span>
            {state.following && (
              <Select
                value={followLevel === 'mentions' ? 'mentions' : 'all'}
                disabled={busy}
                onValueChange={(level) =>
                  run(
                    () => axios.put(`${base}/follow`, { level }, json),
                    'تعذر تحديث المتابعة.'
                  )
                }
              >
                <SelectTrigger size="sm" aria-label="مستوى المتابعة" className="ms-auto w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">كل النشاط</SelectItem>
                  <SelectItem value="mentions">الإشارات فقط</SelectItem>
                </SelectContent>
              </Select>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={state.following ? undefined : 'ms-auto'}
              disabled={busy}
              onClick={() =>
                run(
                  () => axios.put(`${base}/follow`, { following: !state.following }, json),
                  'تعذر تحديث المتابعة.'
                )
              }
            >
              {state.following ? <BellOff size={14} /> : <Bell size={14} />}
              {state.following ? 'إلغاء المتابعة' : 'متابعة السجل'}
            </Button>
          </>
        )}
      </div>
      {panel('tags') && (
        <div className="flex flex-wrap items-center gap-2 border-b px-7 py-3">
          <Tag size={14} className="text-muted-foreground" />
          {tagText === null ? (
            <>
              {state.tags.length ? (
                state.tags.map((tag) => (
                  <Badge key={tag} variant="secondary">
                    {tag}
                  </Badge>
                ))
              ) : (
                <span className="text-xs text-muted-foreground">بلا وسوم</span>
              )}
              {state.canTag && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setTagText(state.tags.join('، '))}
                >
                  تعديل الوسوم
                </Button>
              )}
            </>
          ) : (
            <form
              className="flex flex-1 flex-wrap items-center gap-2"
              onSubmit={async (event) => {
                event.preventDefault()
                const tags = tagText
                  .split(/[,،]/)
                  .map((tag) => tag.trim())
                  .filter(Boolean)
                if (await run(() => axios.put(`${base}/tags`, { tags }, json), 'تعذر حفظ الوسوم.'))
                  setTagText(null)
              }}
            >
              <Input
                aria-label="الوسوم مفصولة بفواصل"
                className="max-w-sm flex-1"
                value={tagText}
                onChange={(event) => setTagText(event.target.value)}
              />
              <Button type="submit" size="sm" disabled={busy}>
                حفظ الوسوم
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setTagText(null)}>
                إلغاء
              </Button>
            </form>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="border-b bg-destructive/10 px-7 py-3 text-xs text-destructive">
          {error}
        </p>
      )}
      {panel('comments') && panel('history') ? (
        <Tabs defaultValue="comments" className="px-7 py-5">
          <TabsList>
            <TabsTrigger value="comments">{commentsTitle}</TabsTrigger>
            <TabsTrigger value="changes">{changesTitle}</TabsTrigger>
          </TabsList>
          <TabsContent value="comments" className="space-y-4 pt-4">
            {comments}
          </TabsContent>
          <TabsContent value="changes" className="pt-4">
            {changes}
          </TabsContent>
        </Tabs>
      ) : panel('comments') ? (
        // A single part needs no tabs: a plain heading names it.
        <div className="space-y-4 px-7 py-5">
          <h3 className="text-sm font-semibold">{commentsTitle}</h3>
          {comments}
        </div>
      ) : panel('history') ? (
        <div className="space-y-4 px-7 py-5">
          <h3 className="text-sm font-semibold">{changesTitle}</h3>
          {changes}
        </div>
      ) : null}
    </section>
  )
}

/** The mention picker and the chosen users, each removable, for a new or edited comment. */
function MentionList({
  base,
  users,
  onChange,
}: {
  base: string
  users: MentionCandidate[]
  onChange: (users: MentionCandidate[]) => void
}) {
  return (
    <>
      <MentionPicker
        base={base}
        onPick={(user) => {
          if (!users.some((entry) => entry.id === user.id)) onChange([...users, user])
        }}
      />
      {users.map((user) => (
        <Badge key={user.id} variant="outline" className="gap-1">
          <UserAvatar user={user} size="xs" />@{user.name}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="rounded-full text-muted-foreground"
            aria-label={`إزالة الإشارة إلى ${user.name}`}
            onClick={() => onChange(users.filter((entry) => entry.id !== user.id))}
          >
            <X size={12} />
          </Button>
        </Badge>
      ))}
    </>
  )
}

function MentionPicker({
  base,
  onPick,
}: {
  base: string
  onPick: (user: MentionCandidate) => void
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [users, setUsers] = useState<MentionCandidate[]>([])
  useEffect(() => {
    if (!open) return
    const timer = setTimeout(async () => {
      try {
        const response = await axios.get<{ data: MentionCandidate[] }>(`${base}/mentions`, {
          ...json,
          params: { search },
        })
        setUsers(response.data.data)
      } catch {
        setUsers([])
      }
    }, 200)
    return () => clearTimeout(timer)
  }, [open, search, base])
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <AtSign size={14} />
          إشارة إلى زميل
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="ابحث بالاسم…" value={search} onValueChange={setSearch} />
          <CommandList>
            <CommandEmpty>لا يوجد زملاء يملكون صلاحية عرض السجل.</CommandEmpty>
            {users.map((user) => (
              <CommandItem
                key={user.id}
                value={String(user.id)}
                onSelect={() => {
                  onPick(user)
                  setOpen(false)
                }}
              >
                <UserAvatar user={user} size="xs" />
                {user.name}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
