import { useEffect, useRef, type ReactNode } from 'react'
import { useMessages } from '~/components/ui/messages'
import { Tabs, TabsContent, TabsList } from '~/components/ui/tabs'

/**
 * A row of the registry Tabs in their default look right below the main header, across the
 * page area (owner decision 22, ADR 049): the pages of an administration section, or the tabs
 * of an application (#217). Each trigger is a link to its page, so the address selects the
 * tab (direct links, reloads, Back and Forward), and the page is the tab panel. Arrow keys
 * move between tabs; Enter opens one (manual activation, since opening a tab loads a page).
 * The row stays in view while the page scrolls; it wraps onto further rows on a large screen
 * and, on a phone, scrolls sideways to its active tab.
 *
 * It wraps the page column, so the row and the panel inside the page share one Tabs root.
 * `kind` names the row's data attributes (`data-<kind>-tabs`, `-row`, `-column`).
 */
export function PageTabs({
  kind,
  value,
  label,
  triggers,
  end,
  children,
  className,
}: {
  kind: 'admin' | 'app'
  /** The active tab's value. */
  value: string
  /** The tab list's accessible name. */
  label: string
  /** `TabsTrigger asChild` links, one per page. */
  triggers: ReactNode
  /** Content at the row's end, after the tabs (an application's shortcuts, #239). */
  end?: ReactNode
  children: ReactNode
  className?: string
}) {
  const { dir } = useMessages()
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const trigger = list.current?.querySelector<HTMLElement>('[data-state="active"]')
    trigger?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [value])
  const tabList = (
    <TabsList ref={list} aria-label={label} wrap>
      {triggers}
    </TabsList>
  )
  return (
    <Tabs
      dir={dir}
      activationMode="manual"
      value={value}
      className={`gap-0 ${className ?? ''}`}
      {...{ [`data-${kind}-tabs`]: '' }}
    >
      <div
        // Under the main header: sticky on a phone, where the document scrolls; outside the
        // page's own scroll region from the large breakpoint, so it never scrolls away.
        className="sticky top-(--shell-header) z-20 shrink-0 border-b border-border bg-background lg:static print:hidden"
        {...{ [`data-${kind}-tabs-row`]: '' }}
      >
        {/* The same centred column as the page below it. */}
        <div
          className="mx-auto max-w-[1440px] px-5 py-2 lg:px-10"
          {...{ [`data-${kind}-tabs-column`]: '' }}
        >
          {end ? (
            // From the medium breakpoint the tabs take the room the end content leaves, on one
            // line; on a phone the end content takes its own line under the tabs.
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="min-w-0 flex-1 max-md:basis-full">{tabList}</div>
              {end}
            </div>
          ) : (
            tabList
          )}
        </div>
      </div>
      {children}
    </Tabs>
  )
}

/** The page inside its tab panel. */
export function PageTabPanel({ value, children }: { value: string; children: ReactNode }) {
  return (
    <TabsContent value={value} className="w-full min-w-0">
      {children}
    </TabsContent>
  )
}
