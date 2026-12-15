import { useForm } from '@inertiajs/react'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import { Dialog, DialogClose } from '~/components/ui/dialog'
import { LongDialogContent } from '~/components/ui/long-dialog'

/**
 * Adds a person without sign-in (ADR 058 §2): a name and an optional e-mail. The server
 * opens the new person's page; errors keep the dialog open with its input.
 */
export function AddPersonDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const form = useForm({ fullName: '', email: '', form: '' })
  return (
    <Dialog
      mode="edit"
      open={open}
      value={{ fullName: form.data.fullName, email: form.data.email }}
      onOpenChange={(next) => {
        if (form.processing) return
        if (!next) {
          form.reset()
          form.clearErrors()
        }
        onOpenChange(next)
      }}
    >
      <LongDialogContent
        title="إضافة شخص"
        description="يُضاف الشخص بلا دخول: يُسند إلى الوحدات والأدوار ويُختار في الحقول، ويُفعَّل دخوله لاحقًا بدعوة."
        width="lg"
        footer={
          <>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={form.processing}>
                إلغاء
              </Button>
            </DialogClose>
            <Button type="submit" form="add-person" disabled={form.processing}>
              {form.processing ? 'جارٍ الإضافة…' : 'إضافة الشخص'}
            </Button>
          </>
        }
      >
        <form
          id="add-person"
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault()
            form.post('/admin/users', { preserveScroll: true, preserveState: true })
          }}
        >
          {form.errors.form && (
            <p role="alert" className="text-sm text-destructive">
              {form.errors.form}
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="person-full-name">الاسم الكامل</Label>
            <Input
              id="person-full-name"
              required
              maxLength={120}
              value={form.data.fullName}
              onChange={(event) => form.setData('fullName', event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="person-email">البريد الإلكتروني (اختياري)</Label>
            <Input
              id="person-email"
              type="email"
              dir="ltr"
              maxLength={254}
              value={form.data.email}
              onChange={(event) => form.setData('email', event.target.value)}
            />
            <p className="text-sm text-muted-foreground">
              يُستخدم لدعوته إلى الدخول لاحقًا، ولمطابقته عند الدخول الموحّد.
            </p>
          </div>
        </form>
      </LongDialogContent>
    </Dialog>
  )
}
