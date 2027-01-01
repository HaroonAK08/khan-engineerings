"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import { ChevronLeft, ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * When the table is wider than the screen (small screen or zoomed in), left and
 * right buttons appear at the bottom centre of the screen.
 */

/** How much of an element is on screen, in pixels. */
function onScreen(node: Element) {
  const r = node.getBoundingClientRect()
  return Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0))
}

/** With several wide tables on screen, the buttons belong to the most visible one. */
function ownsButtons(node: HTMLElement) {
  // Ledger screens (HorizontalScroll) already have their own buttons.
  if (node.closest(".dense-table")) return false
  const mine = onScreen(node)
  return (
    mine > 60 &&
    [...document.querySelectorAll('[data-slot="table-container"]')].every(
      (other) =>
        other === node ||
        other.scrollWidth <= other.clientWidth + 1 ||
        onScreen(other) <= mine
    )
  )
}

function Table({
  className,
  containerClassName,
  ...props
}: React.ComponentProps<"table"> & { containerClassName?: string }) {
  const box = React.useRef<HTMLDivElement>(null)
  const [more, setMore] = React.useState({ left: false, right: false })

  const check = React.useCallback(() => {
    const node = box.current
    if (!node) return
    const max = ownsButtons(node) ? node.scrollWidth - node.clientWidth : 0
    // Right-to-left pages count scrollLeft from 0 down to -max.
    const start = getComputedStyle(node).direction === "rtl" ? -max : 0
    const left = max > 1 && node.scrollLeft > start + 1
    const right = max > 1 && node.scrollLeft < start + max - 1
    setMore((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right }
    )
  }, [])

  React.useEffect(() => {
    const node = box.current
    if (!node) return
    const observer = new ResizeObserver(check)
    observer.observe(node)
    if (node.firstElementChild) observer.observe(node.firstElementChild)
    // Capture phase also hears scrolling inside cards, not only the page.
    window.addEventListener("scroll", check, true)
    window.addEventListener("resize", check)
    return () => {
      observer.disconnect()
      window.removeEventListener("scroll", check, true)
      window.removeEventListener("resize", check)
    }
  }, [check])

  const move = (way: 1 | -1) =>
    box.current?.scrollBy({
      left: way * box.current.clientWidth * 0.6,
      behavior: "smooth",
    })
  const button =
    "pointer-events-auto flex h-10 w-14 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-md disabled:opacity-35"

  return (
    <div className="w-full min-w-0">
      <div
        ref={box}
        onScroll={check}
        data-slot="table-container"
        className={cn("relative w-full overflow-x-auto", containerClassName)}
      >
        <table
          data-slot="table"
          className={cn("w-full caption-bottom text-base", className)}
          {...props}
        />
      </div>
      {more.left || more.right
        ? createPortal(
            <div
              dir="ltr"
              className="pointer-events-none fixed inset-x-0 bottom-1 z-40 flex justify-center gap-3 print:hidden"
            >
              <button
                type="button"
                aria-label="Scroll left"
                className={button}
                disabled={!more.left}
                onClick={() => move(-1)}
              >
                <ChevronLeft className="size-6" />
              </button>
              <button
                type="button"
                aria-label="Scroll right"
                className={button}
                disabled={!more.right}
                onClick={() => move(1)}
              >
                <ChevronRight className="size-6" />
              </button>
            </div>,
            document.body
          )
        : null}
    </div>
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
        "h-12 px-3 text-start align-middle text-base font-medium whitespace-nowrap text-foreground [&:has([role=checkbox])]:pe-0",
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
        "p-3 align-middle whitespace-nowrap [&:has([role=checkbox])]:pe-0",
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
