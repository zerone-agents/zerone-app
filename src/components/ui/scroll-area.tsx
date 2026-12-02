"use client"

import * as React from "react"
import { ScrollArea as ScrollAreaPrimitive } from "radix-ui"
import { motion } from "motion/react"

import { cn } from "@/lib/utils"

const MotionViewport = motion.create(ScrollAreaPrimitive.Viewport)

function ScrollArea({
  className,
  children,
  layoutScroll = false,
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.Root> & { layoutScroll?: boolean }) {
  // Layout animations need the actual scroll offset, rather than the root's.
  const Viewport = layoutScroll ? MotionViewport : ScrollAreaPrimitive.Viewport
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative", className)}
      {...props}
    >
      <Viewport
        {...(layoutScroll ? { layoutScroll: true } : {})}
        data-slot="scroll-area-viewport"
        // Let layout animation move rows without the browser anchoring the
        // viewport to a row that has just moved to the top of the list.
        style={layoutScroll ? { overflowAnchor: "none" } : undefined}
        className="focus-visible:ring-ring/50 size-full rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:outline-1"
      >
        {children}
      </Viewport>
      <ScrollBar />
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>) {
  return (
    <ScrollAreaPrimitive.ScrollAreaScrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={cn(
        "flex touch-none p-px transition-colors select-none",
        orientation === "vertical" &&
          "h-full w-2.5 border-l border-l-transparent",
        orientation === "horizontal" &&
          "h-2.5 flex-col border-t border-t-transparent",
        className
      )}
      {...props}
    >
      <ScrollAreaPrimitive.ScrollAreaThumb
        data-slot="scroll-area-thumb"
        className="bg-border relative flex-1 rounded-full"
      />
    </ScrollAreaPrimitive.ScrollAreaScrollbar>
  )
}

export { ScrollArea, ScrollBar }
