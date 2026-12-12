import type { ReactNode } from 'react'
import { usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { Link2 } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { useMessages } from '~/components/ui/messages'
import { TabsTrigger } from '~/components/ui/tabs'
import { PageTabPanel, PageTabs } from '~/components/page-tabs'
import { tabIcon } from '~/components/page_icons'
import { appFor, navigationAddress, type AppEntry } from '~/components/shell_navigation'

/**
 * The application and tab of the current page, when the application has more than one tab
 * to show. Administration pages are never application tabs.
 */
function useAppTabs() {
  const page = usePage<{ applications?: AppEntry[]; overlay?: { list?: string } }>()
  const current = appFor(page.props.applications ?? [], navigationAddress(page.props, page.url))
  return current && (current.app.tabs.length > 1 || current.app.links?.length) ? current : null
}

/**
 * The tabs of the current application (#217) under the header: its designed pages, then its
 * resource lists, the row the administration sections use (`PageTabs`). The sidebar shows one
 * entry per application; every tab here opens a page the user may see. The application's
 * shortcuts to other applications (`Module.links`, #239) close the row, apart from its tabs:
 * they open another application, so they are links, not tabs.
 */
export function AppTabs({ children, className }: { children: ReactNode; className?: string }) {
  const { t } = useMessages()
  const current = useAppTabs()
  if (!current) return <div className={className}>{children}</div>
  const { app, tab } = current
  return (
    <PageTabs
      kind="app"
      value={tab.href}
      label={t('صفحات التطبيق: {application}', { application: app.label })}
      className={className}
      triggers={app.tabs.map((entry) => {
        const Icon = tabIcon(entry)
        return (
          <TabsTrigger key={entry.href} value={entry.href} asChild>
            <Link href={entry.href} data-tab-kind={entry.kind}>
              <Icon strokeWidth={1.6} />
              {entry.label}
            </Link>
          </TabsTrigger>
        )
      })}
      end={
        app.links?.length ? (
          <nav
            aria-label={t('اختصارات إلى تطبيقات أخرى')}
            className="flex flex-wrap items-center gap-1 md:shrink-0 md:self-start md:justify-end"
            data-app-links=""
          >
            {app.links.map((link) => (
              <Button
                key={link.href}
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-foreground"
                asChild
              >
                <Link href={link.href} data-link-module={link.module}>
                  <Link2 strokeWidth={1.6} />
                  {link.label}
                </Link>
              </Button>
            ))}
          </nav>
        ) : null
      }
    >
      {children}
    </PageTabs>
  )
}

/** The page inside its application's tab panel; any other page passes through. */
export function AppTabPanel({ children }: { children: ReactNode }) {
  const current = useAppTabs()
  if (!current) return <>{children}</>
  return <PageTabPanel value={current.tab.href}>{children}</PageTabPanel>
}
