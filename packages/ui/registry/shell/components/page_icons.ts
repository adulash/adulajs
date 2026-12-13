import {
  CalendarClock,
  CalendarDays,
  ChartColumn,
  ClipboardList,
  FileText,
  Inbox,
  KanbanSquare,
  LayoutDashboard,
  LayoutList,
  Map,
  type LucideIcon,
} from 'lucide-react'

/**
 * Icons of application tabs (#217). Project-owned: a page names a key here in its module
 * (`pages: [{ ..., icon: 'calendar-clock' }]`); add keys as pages need them. A page whose key
 * is missing, or that names none, shows `PAGE_ICON`; resource lists show `LIST_ICON`, the
 * icon of a list everywhere in the shell.
 */
export const PAGE_ICONS: Record<string, LucideIcon> = {
  'calendar-clock': CalendarClock,
  'calendar-days': CalendarDays,
  'chart-column': ChartColumn,
  'file-text': FileText,
  'inbox': Inbox,
  'kanban': KanbanSquare,
  'layout-dashboard': LayoutDashboard,
  'map': Map,
}

export const PAGE_ICON: LucideIcon = LayoutList
export const LIST_ICON: LucideIcon = ClipboardList

/** The icon of one application tab. */
export function tabIcon(tab: { kind: 'page' | 'resource'; icon?: string }): LucideIcon {
  if (tab.kind === 'resource') return LIST_ICON
  return (tab.icon && PAGE_ICONS[tab.icon]) || PAGE_ICON
}
