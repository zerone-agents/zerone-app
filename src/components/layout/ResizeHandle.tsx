"use client";

import { useCallback, useRef } from "react";
import { cn } from "@/lib/utils";

interface ResizeHandleProps {
  side: "left" | "right";
  onResize: (delta: number) => void;
  onResizeStart?: () => void;
  onResizeEnd?: () => void;
  hideLine?: boolean;
}

export function ResizeHandle({ side, onResize, onResizeStart, onResizeEnd, hideLine }: ResizeHandleProps) {
  console.log('[ResizeHandle] render side=' + side + ' hideLine=' + JSON.stringify(hideLine));
  const isDragging = useRef(false);
  const startX = useRef(0);
  const elementRef = useRef<HTMLElement | null>(null);

  const cleanup = useCallback(() => {
    if (!isDragging.current) return;
    isDragging.current = false;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    onResizeEnd?.();
  }, [onResizeEnd]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      isDragging.current = true;
      startX.current = e.clientX;
      elementRef.current = e.currentTarget as HTMLElement;
      elementRef.current.setPointerCapture(e.pointerId);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      onResizeStart?.();
    },
    [onResizeStart]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!isDragging.current) return;
      const delta = e.clientX - startX.current;
      startX.current = e.clientX;
      onResize(delta);
    },
    [onResize]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent) => {
      if (!isDragging.current) return;
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {}
      cleanup();
    },
    [cleanup]
  );

  const handleLostPointerCapture = useCallback(() => {
    cleanup();
  }, [cleanup]);

  return (
    <div
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={handleLostPointerCapture}
      className={cn(
        "group relative z-10 flex w-1 shrink-0 cursor-col-resize items-center justify-center touch-none",
        side === "left" ? "-ml-0.5" : "-mr-0.5",
        hideLine && "bg-sidebar"
      )}
    >
      {!hideLine && <div className="h-full w-px bg-border" style={{ minHeight: '20px', outline: '1px solid red' }} />}
    </div>
  );
}
