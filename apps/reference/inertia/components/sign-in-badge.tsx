import type { SignInStatus } from 'adula'
import { Badge } from '~/components/ui/badge'

const STATES: Record<
  SignInStatus,
  { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }
> = {
  enabled: { label: 'الدخول مفعّل', variant: 'default' },
  none: { label: 'بلا دخول', variant: 'secondary' },
  invited: { label: 'مدعو', variant: 'outline' },
  disabled: { label: 'معطّل', variant: 'destructive' },
}

/** A person's state as the administration screens show it (ADR 058 §1). */
export function SignInBadge({ state, children }: { state?: SignInStatus; children?: string }) {
  const { label, variant } = STATES[state ?? 'enabled']
  return <Badge variant={variant}>{children ?? label}</Badge>
}
