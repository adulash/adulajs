import { useState, type FormEvent, type ReactElement } from 'react'
import { Head, router } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { CornerDownLeft, Hash, Pencil, Plus, Tags, Trash2 } from 'lucide-react'
import type { StructureAction, StructureNode, OrgUnitTypeOption } from 'adula'
import Workspace from '~/layouts/workspace'
import { AdminHeader } from '~/components/admin-nav'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import { ResourceSelect } from '~/components/ui/resource-field'
import { Badge } from '~/components/ui/badge'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { useDialogParam } from '~/components/ui/dialog_param'
import { memberCount } from '~/components/member_count'

/**
 * `types` is null when the system declares no unit types and the type is free text. Each
 * unit carries the actions the grandparent rule allows (ADR 057 §5): `actions` on the unit,
 * `childActions` under it; `rootActions` at the root level. The server checks again.
 */
type Props = {
  units: StructureNode[]
  rootActions: StructureAction[]
  types: OrgUnitTypeOption[] | null
}
type Draft = { parentId: number | null; name: string; type: string; code: string }
/** Indents nested units in a flat list so the hierarchy stays readable. */
const unitOption = (top: number) => (unit: StructureNode) => ({
  value: String(unit.id),
  label: `${'· '.repeat(unit.depth - top)}${unit.name}`,
})

export default function OrgUnitsIndex({ units, rootActions, types }: Props) {
  const [creating, setCreating] = useState<Draft | null>(null)
  // A reader below the root sees their branch from its own top level.
  const top = units.length ? Math.min(...units.map((unit) => unit.depth)) : 1
  const option = unitOption(top)
  /** Parents a unit may be created under or moved into; the root level when allowed. */
  const parentsFor = (action: 'create' | 'move') =>
    units.filter((unit) => unit.childActions.includes(action))
  const rootAllows = (action: 'create' | 'move') => rootActions.includes(action)
  const rootLabel = (action: 'create' | 'move') =>
    rootAllows(action) ? '— الجذر —' : 'اختر الوحدة الأم'
  const canCreate = rootAllows('create') || parentsFor('create').length > 0
  const typeLabel = (key: string) => types?.find((type) => type.key === key)?.label ?? key
  /** The declared types allowed under a parent (ADR 057 §1); the server checks again. */
  const allowedUnder = (parentId: number | null) => {
    const parentType =
      parentId === null ? null : (units.find((u) => u.id === parentId)?.type ?? null)
    return (types ?? []).filter((type) => !type.parents || type.parents.includes(parentType))
  }
  const typeOptions = (list: OrgUnitTypeOption[]) =>
    list.map((type) => ({ value: type.key, label: type.label }))
  const draftFor = (parentId: number | null): Draft => ({
    parentId,
    name: '',
    code: '',
    type: types ? (allowedUnder(parentId)[0]?.key ?? '') : 'department',
  })
  /** Opening without a parent starts at the root when allowed, else at the first allowed parent. */
  const firstParent = () => (rootAllows('create') ? null : (parentsFor('create')[0]?.id ?? null))
  // `?new=1` opens the create dialog (decision 30); a sub-unit's parent comes with the opening.
  const createDialog = useDialogParam<true, number>(
    'new',
    (value) => (value === '1' ? true : undefined),
    {
      onOpen: (_open, _value, parentId) =>
        setCreating(draftFor(parentId === undefined ? firstParent() : parentId)),
    }
  )
  const [coding, setCoding] = useState<StructureNode | null>(null)
  const [codeTo, setCodeTo] = useState('')
  const [retyping, setRetyping] = useState<StructureNode | null>(null)
  const [retypeTo, setRetypeTo] = useState('')
  const [renaming, setRenaming] = useState<StructureNode | null>(null)
  const [renameTo, setRenameTo] = useState('')
  const [deleting, setDeleting] = useState<StructureNode | null>(null)
  const [targets, setTargets] = useState<Record<number, string>>({})
  const options = { preserveScroll: true, preserveState: true }
  const submitCreate = (event: FormEvent) => {
    event.preventDefault()
    if (!creating) return
    router.post('/admin/org-units', creating, {
      ...options,
      // A refused unit returns with an error message; the dialog stays open with the draft.
      onSuccess: (page) => !page.flash?.error && createDialog.close(),
    })
  }
  const submitRename = (event: FormEvent) => {
    event.preventDefault()
    if (!renaming) return
    router.patch(
      `/admin/org-units/${renaming.id}`,
      { name: renameTo },
      { ...options, onSuccess: () => setRenaming(null) }
    )
  }
  const submitCode = (event: FormEvent) => {
    event.preventDefault()
    if (!coding) return
    router.post(
      `/admin/org-units/${coding.id}/code`,
      { code: codeTo },
      // A taken code returns with the reason; the dialog stays open.
      { ...options, onSuccess: (page) => !page.flash?.error && setCoding(null) }
    )
  }
  const submitRetype = (event: FormEvent) => {
    event.preventDefault()
    if (!retyping) return
    router.post(
      `/admin/org-units/${retyping.id}/type`,
      { type: retypeTo },
      // A refused change returns with the reason; the dialog stays open.
      { ...options, onSuccess: (page) => !page.flash?.error && setRetyping(null) }
    )
  }
  const move = (unit: StructureNode) => {
    const chosen = targets[unit.id] ?? String(unit.parentId ?? '')
    router.post(`/admin/org-units/${unit.id}/move`, { parentId: chosen || null }, options)
  }
  /**
   * Parents a unit may move under: allowed by the rule, not itself or below it, and never one
   * that would bring a unit from outside the reader's scope inside it (owner's decision 1b).
   */
  const candidates = (unit: StructureNode) =>
    parentsFor('move').filter(
      (other) =>
        other.id !== unit.id &&
        !other.path.startsWith(`${unit.path}.`) &&
        (unit.inScope || !other.inScope)
    )
  return (
    <>
      <Head title="الهيكل التنظيمي" />
      <AdminHeader
        title="الهيكل التنظيمي"
        description="شجرة واحدة لكل المستويات؛ نقل وحدة يحدّث نطاق كل ما تحتها فوراً."
      >
        {canCreate && (
          <Button onClick={() => createDialog.open()}>
            <Plus size={16} />
            إضافة وحدة
          </Button>
        )}
      </AdminHeader>
      <ul className="space-y-2">
        {units.map((unit) => (
          <li
            key={unit.id}
            className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-3"
            style={{ marginInlineStart: `${(unit.depth - top) * 24}px` }}
          >
            <span className="min-w-48 flex-1">
              <strong className="block">
                <Link href={`/admin/org-units/${unit.id}`} className="hover:underline">
                  {unit.name}
                </Link>
                {unit.code && (
                  <Badge variant="secondary" className="ms-2 font-mono" dir="ltr">
                    {unit.code}
                  </Badge>
                )}
              </strong>
              <span className="text-xs text-muted-foreground">
                {typeLabel(unit.type)}
                <span className="mx-2">·</span>
                <span dir="ltr">{unit.path}</span>
              </span>
            </span>
            <Badge variant="outline">{memberCount(unit.members)}</Badge>
            {unit.actions.includes('move') && (
              <span className="flex items-center gap-1">
                <ResourceSelect
                  aria-label={`نقل ${unit.name} إلى`}
                  className="h-8 w-48 text-xs"
                  value={targets[unit.id] ?? String(unit.parentId ?? '')}
                  placeholder={rootLabel('move')}
                  options={candidates(unit).map(option)}
                  onChange={(value) => setTargets((current) => ({ ...current, [unit.id]: value }))}
                />
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`نقل ${unit.name}`}
                  // Nothing to move until another parent is chosen.
                  disabled={(targets[unit.id] ?? String(unit.parentId ?? '')) === String(unit.parentId ?? '')}
                  onClick={() => move(unit)}
                >
                  <CornerDownLeft size={14} />
                  نقل
                </Button>
              </span>
            )}
            <span className="flex items-center gap-1">
              {unit.childActions.includes('create') && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`إضافة وحدة فرعية تحت ${unit.name}`}
                  onClick={() => createDialog.open('1', unit.id)}
                >
                  <Plus size={15} />
                </Button>
              )}
              {unit.actions.includes('rename') && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`إعادة تسمية ${unit.name}`}
                  onClick={() => {
                    setRenaming(unit)
                    setRenameTo(unit.name)
                  }}
                >
                  <Pencil size={15} />
                </Button>
              )}
              {unit.actions.includes('code') && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`رمز ${unit.name}`}
                  onClick={() => {
                    setCoding(unit)
                    setCodeTo(unit.code ?? '')
                  }}
                >
                  <Hash size={15} />
                </Button>
              )}
              {unit.actions.includes('retype') && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`تغيير نوع ${unit.name}`}
                  onClick={() => {
                    setRetyping(unit)
                    setRetypeTo(unit.type)
                  }}
                >
                  <Tags size={15} />
                </Button>
              )}
              {unit.actions.includes('delete') && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`حذف ${unit.name}`}
                  onClick={() => setDeleting(unit)}
                >
                  <Trash2 size={15} />
                </Button>
              )}
            </span>
          </li>
        ))}
        {units.length === 0 && (
          <li className="rounded-xl border border-dashed border-border p-10 text-center text-muted-foreground">
            لا وحدات بعد؛ أضف الوحدة الجذر أولاً.
          </li>
        )}
      </ul>
      <Dialog
        open={createDialog.item !== null && creating !== null}
        onOpenChange={(open) => !open && createDialog.close()}
      >
        <DialogContent>
          <form onSubmit={submitCreate} className="space-y-5">
            <DialogHeader>
              <DialogTitle>وحدة جديدة</DialogTitle>
              <DialogDescription>تُضاف تحت الوحدة الأم المختارة أو كجذر.</DialogDescription>
            </DialogHeader>
            <div className="space-y-1">
              <Label htmlFor="unit-parent">الوحدة الأم</Label>
              <ResourceSelect
                id="unit-parent"
                value={String(creating?.parentId ?? '')}
                placeholder={rootLabel('create')}
                options={parentsFor('create').map(option)}
                onChange={(value) =>
                  setCreating((draft) => {
                    if (!draft) return draft
                    const parentId = value ? Number(value) : null
                    // Keep the chosen type when the new parent still allows it.
                    const keep =
                      !types || allowedUnder(parentId).some((type) => type.key === draft.type)
                    return { ...draft, parentId, type: keep ? draft.type : draftFor(parentId).type }
                  })
                }
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="unit-name">الاسم</Label>
              <Input
                id="unit-name"
                value={creating?.name ?? ''}
                onChange={(event) =>
                  setCreating((draft) => (draft ? { ...draft, name: event.target.value } : draft))
                }
                required
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="unit-type">النوع</Label>
              {types ? (
                <ResourceSelect
                  id="unit-type"
                  value={creating?.type ?? ''}
                  placeholder="لا نوع مسموح تحت هذه الوحدة"
                  options={typeOptions(allowedUnder(creating?.parentId ?? null))}
                  onChange={(value) =>
                    setCreating((draft) => (draft ? { ...draft, type: value } : draft))
                  }
                />
              ) : (
                <Input
                  id="unit-type"
                  value={creating?.type ?? ''}
                  onChange={(event) =>
                    setCreating((draft) => (draft ? { ...draft, type: event.target.value } : draft))
                  }
                  required
                />
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor="unit-code">الرمز (اختياري)</Label>
              <Input
                id="unit-code"
                dir="ltr"
                maxLength={32}
                value={creating?.code ?? ''}
                onChange={(event) =>
                  setCreating((draft) => (draft ? { ...draft, code: event.target.value } : draft))
                }
              />
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  إلغاء
                </Button>
              </DialogClose>
              <Button type="submit">إضافة</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={coding !== null} onOpenChange={(open) => !open && setCoding(null)}>
        <DialogContent>
          <form onSubmit={submitCode} className="space-y-5">
            <DialogHeader>
              <DialogTitle>رمز {coding?.name}</DialogTitle>
              <DialogDescription>
                حتى 32 حرفًا بلا مسافات، لا يتكرر بين الوحدات. اتركه فارغًا لإزالة الرمز.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1">
              <Label htmlFor="code-unit">الرمز</Label>
              <Input
                id="code-unit"
                dir="ltr"
                maxLength={32}
                value={codeTo}
                onChange={(event) => setCodeTo(event.target.value)}
              />
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  إلغاء
                </Button>
              </DialogClose>
              <Button type="submit">حفظ</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={retyping !== null} onOpenChange={(open) => !open && setRetyping(null)}>
        <DialogContent>
          <form onSubmit={submitRetype} className="space-y-5">
            <DialogHeader>
              <DialogTitle>تغيير نوع {retyping?.name}</DialogTitle>
              <DialogDescription>
                يُرفض التغيير إن لم يسمح النوع الجديد بموقع الوحدة أو بوحداتها الفرعية.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1">
              <Label htmlFor="retype-unit">النوع الجديد</Label>
              {types ? (
                <ResourceSelect
                  id="retype-unit"
                  value={retypeTo}
                  placeholder="اختر النوع"
                  options={typeOptions(allowedUnder(retyping?.parentId ?? null))}
                  onChange={setRetypeTo}
                />
              ) : (
                <Input
                  id="retype-unit"
                  value={retypeTo}
                  onChange={(event) => setRetypeTo(event.target.value)}
                  required
                />
              )}
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  إلغاء
                </Button>
              </DialogClose>
              <Button type="submit">حفظ</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent>
          <form onSubmit={submitRename} className="space-y-5">
            <DialogHeader>
              <DialogTitle>إعادة تسمية {renaming?.name}</DialogTitle>
            </DialogHeader>
            <div className="space-y-1">
              <Label htmlFor="rename-unit">الاسم الجديد</Label>
              <Input
                id="rename-unit"
                value={renameTo}
                onChange={(event) => setRenameTo(event.target.value)}
                required
              />
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  إلغاء
                </Button>
              </DialogClose>
              <Button type="submit">حفظ</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>حذف {deleting?.name}؟</DialogTitle>
            <DialogDescription>
              يُرفض الحذف إن كانت للوحدة وحدات فرعية أو أعضاء أو سجلات مقيدة بها.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                إلغاء
              </Button>
            </DialogClose>
            <Button
              type="button"
              variant="destructive"
              onClick={() =>
                deleting &&
                router.delete(`/admin/org-units/${deleting.id}`, {
                  ...options,
                  onSuccess: () => setDeleting(null),
                })
              }
            >
              حذف
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
OrgUnitsIndex.layout = (page: ReactElement) => <Workspace>{page}</Workspace>
