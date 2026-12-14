import { useForm } from '@inertiajs/react'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import { Dialog, DialogClose } from '~/components/ui/dialog'
import { LongDialogContent } from '~/components/ui/long-dialog'

/**
 * Activates a person's sign-in through an invitation (ADR 058 §4): the e-mail starts as the
 * stored one and may be corrected. The person proves the address and chooses a password;
 * the administrator never sees one.
 */
export function ActivateSignInDialog({
  open,
  onOpenChange,
  url,
  name,
  email,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  url: string
  name: string
  email: string
}) {
  const form = useForm({ email, form: '' })
  return (
    <Dialog
      mode="edit"
      open={open}
      value={{ email: form.data.email }}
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
        title={`تفعيل دخول ${name}`}
        description="تُرسل دعوة صالحة لمدة 24 ساعة؛ يُفعَّل الدخول حين يختار الشخص كلمة مروره. تبقى وحداته وأدواره كما هي."
        width="lg"
        footer={
          <>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={form.processing}>
                إلغاء
              </Button>
            </DialogClose>
            <Button type="submit" form="activate-sign-in" disabled={form.processing}>
              {form.processing ? 'جارٍ الإرسال…' : 'إرسال الدعوة'}
            </Button>
          </>
        }
      >
        <form
          id="activate-sign-in"
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault()
            // Success returns to the person's page without `?activate`, which closes the dialog.
            form.post(url, { preserveScroll: true, preserveState: true })
          }}
        >
          {form.errors.form && (
            <p role="alert" className="text-sm text-destructive">
              {form.errors.form}
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="activate-email">البريد الإلكتروني</Label>
            <Input
              id="activate-email"
              type="email"
              dir="ltr"
              required
              maxLength={254}
              value={form.data.email}
              onChange={(event) => form.setData('email', event.target.value)}
            />
          </div>
        </form>
      </LongDialogContent>
    </Dialog>
  )
}
