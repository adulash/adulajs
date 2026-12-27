import { useState, type FormEvent, type ReactElement } from 'react'
import { Head, router, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { Search, TriangleAlert } from 'lucide-react'
import type { UserPage } from 'adula'
import Workspace from '~/layouts/workspace'
import { AdminHeader } from '~/components/admin-nav'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Badge } from '~/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '~/components/ui/alert'
import { UserAvatar } from '~/components/ui/user-avatar'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { InviteUserDialog, closeInvite, openInvite } from '~/components/invite-user-dialog'
import { AddPersonDialog } from '~/components/add-person-dialog'
import { SignInBadge } from '~/components/sign-in-badge'
import { useDialogParam } from '~/components/ui/dialog_param'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'

type Props = {
  users: UserPage
  search: string
  canCreatePerson?: boolean
  /** Signup and a provider are open while persons without e-mail exist (ADR 058 §6). */
  ssoPersonWarning?: boolean
}

export default function UsersIndex({ users, search, canCreatePerson, ssoPersonWarning }: Props) {
  // `?person=new` opens «إضافة شخص» over the list (decision 30).
  const adding = useDialogParam('person', (value) => (value === 'new' ? true : undefined))
  const page = usePage<{ canInviteUsers?: boolean }>()
  const { canInviteUsers } = page.props
  // `?invite=1` opens the invitation over the list, so the address can be shared or reloaded.
  const query = new URLSearchParams(page.url.split('?')[1] ?? '')
  const inviting = Boolean(canInviteUsers) && query.has('invite')
  const listHref = (params: URLSearchParams) => {
    const rest = params.toString()
    return `/admin/users${rest ? `?${rest}` : ''}`
  }
  const withInvite = new URLSearchParams(query)
  withInvite.set('invite', '1')
  const inviteHref = listHref(withInvite)
  const [term, setTerm] = useState(search)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    router.get('/admin/users', term ? { q: term } : {}, { preserveState: true })
  }
  const next = users.nextCursor
    ? `/admin/users?cursor=${users.nextCursor}${search ? `&q=${encodeURIComponent(search)}` : ''}`
    : null
  return (
    <>
      <Head title="الأشخاص" />
      <AdminHeader title="الأشخاص" description="الأدوار والوحدات وحالة الدخول لكل شخص.">
        {canCreatePerson && (
          <Button variant="outline" onClick={() => adding.open('new')}>
            إضافة شخص
          </Button>
        )}
        {canInviteUsers && (
          <Button asChild>
            <Link href={inviteHref} onClick={openInvite}>
              دعوة مستخدم
            </Link>
          </Button>
        )}
      </AdminHeader>
      {ssoPersonWarning && (
        <Alert
          className="mb-6 border-warning/30 bg-warning/10 [&>svg]:text-warning"
          data-sso-person-warning
        >
          <TriangleAlert />
          <AlertTitle>يوجد أشخاص ليس لهم بريد إلكتروني</AlertTitle>
          <AlertDescription>
            إنشاء الحسابات الجديدة مفتوح، والدخول عبر مزوّد خارجي متاح. إذا دخل أحد هؤلاء الأشخاص
            عبر المزوّد أول مرة، فسينشئ النظام له حسابًا جديدًا منفصلًا عن سجله الحالي. لتجنب ذلك،
            أضف بريده الإلكتروني في صفحته، ثم ادعه للدخول.
          </AlertDescription>
        </Alert>
      )}
      <form onSubmit={submit} role="search" className="mb-6 flex flex-wrap gap-2">
        <Input
          aria-label="البحث عن مستخدم"
          placeholder="البريد أو الاسم"
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          className="max-w-sm bg-card"
        />
        <Button type="submit" variant="outline">
          <Search size={16} />
          بحث
        </Button>
      </form>
      <section className="overflow-hidden rounded-xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>المستخدم</TableHead>
              <TableHead>الأدوار</TableHead>
              <TableHead>الوحدات</TableHead>
              <TableHead>الحالة</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.data.map((user) => (
              <TableRow key={user.id}>
                <TableCell className="min-w-40 whitespace-normal">
                  <span className="flex items-center gap-3">
                    <UserAvatar
                      user={{ id: user.id, name: user.fullName, avatarUrl: user.avatarUrl }}
                      size="sm"
                    />
                    <span className="min-w-0">
                      <strong className="block wrap-anywhere">{user.fullName || '—'}</strong>
                      <span className="block text-xs wrap-anywhere text-muted-foreground" dir="ltr">
                        {user.email}
                      </span>
                    </span>
                  </span>
                </TableCell>
                <TableCell className="min-w-0">
                  <span className="flex flex-wrap gap-1">
                    {user.roles.length === 0 && (
                      <span className="text-xs text-muted-foreground">بلا أدوار</span>
                    )}
                    {user.roles.map((role) => (
                      <NameBadge key={role.id} variant="secondary">
                        {role.orgUnit ? `${role.role} · ${role.orgUnit}` : role.role}
                      </NameBadge>
                    ))}
                  </span>
                </TableCell>
                <TableCell className="min-w-0">
                  <span className="flex flex-wrap gap-1">
                    {user.orgUnits.map((unit) => (
                      <NameBadge key={unit.id} variant="outline">
                        {unit.name}
                      </NameBadge>
                    ))}
                  </span>
                </TableCell>
                <TableCell>
                  <SignInBadge state={user.signIn} />
                </TableCell>
                <TableCell>
                  <Button asChild size="sm" variant="ghost">
                    <Link href={`/admin/users/${user.id}`}>تفاصيل</Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {users.data.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  لا يوجد مستخدمون مطابقون.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        {next && (
          <div className="border-t border-border p-4 text-center">
            <Button asChild variant="outline">
              <Link href={next}>الصفحة التالية</Link>
            </Button>
          </div>
        )}
      </section>
      <InviteUserDialog open={inviting} onClose={closeInvite} />
      {canCreatePerson && (
        <AddPersonDialog
          open={adding.item !== null}
          onOpenChange={(next) => {
            if (!next) adding.close()
          }}
        />
      )}
    </>
  )
}
/**
 * A role or unit name as a standard Badge. Badges wrap whole onto the next line of their cell; a
 * single name longer than the cell is cut with an ellipsis and shown in full in a Tooltip, so
 * every column stays inside the table frame with the sidebar expanded.
 */
function NameBadge({ variant, children }: { variant: 'secondary' | 'outline'; children: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant={variant} className="max-w-full" tabIndex={0}>
          <span className="max-w-48 truncate">{children}</span>
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{children}</TooltipContent>
    </Tooltip>
  )
}

UsersIndex.layout = (page: ReactElement) => <Workspace>{page}</Workspace>
