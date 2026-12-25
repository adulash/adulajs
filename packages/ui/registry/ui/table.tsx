import * as React from "react"
import { cn } from "cn"

import { useMessages } from "~/components/ui/messages"
import { ScrollArea, ScrollBar } from "~/components/ui/scroll-area"

// AdulaJS: a table wider than its column scrolls sideways inside a shadcn Scroll Area, so it
// draws the theme's thin bar instead of the browser's native one (ADR 055, #177). The bar shows
// while the table overflows. `scrollArea={false}` keeps shadcn's plain container for a table
// whose parent handles the overflow itself. The main list keeps the Scroll Area and leaves its
// viewport visible while the columns fit, so its sticky header follows the page.
function Table({
  className,
  scrollArea = true,
  ...props
}: React.ComponentProps<"table"> & {
  /** Scroll sideways inside a Scroll Area (the default), or keep shadcn's plain container. */
  scrollArea?: boolean
}) {
  const { dir } = useMessages()
  const table = (
    <table
      data-slot="table"
      className={cn("w-full caption-bottom text-sm", className)}
      {...props}
    />
  )
  if (!scrollArea)
    return (
      <div
        data-slot="table-container"
        className="relative w-full overflow-x-auto"
      >
        {table}
      </div>
    )
  // Radix lays the area out left to right unless told the reading direction.
  return (
    <ScrollArea
      dir={dir}
      type="auto"
      data-slot="table-container"
      className="relative w-full"
    >
      {table}
      <ScrollBar orientation="horizontal" />
    </ScrollArea>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn("[&_tr]:border-b", className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "border-t bg-muted/50 font-medium [&>tr]:last:border-b-0",
        className
      )}
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted",
        className
      )}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-10 px-2 text-start align-middle font-medium whitespace-nowrap text-foreground [&:has([role=checkbox])]:pe-0 [&>[role=checkbox]]:translate-y-[2px]",
        className
      )}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pe-0 [&>[role=checkbox]]:translate-y-[2px]",
        className
      )}
      {...props}
    />
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
