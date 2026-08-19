'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { CollapseFooter } from './collapse-footer';

interface CollapsibleStreamBodyProps {
  children: ReactNode;
  isStreaming: boolean;
  onCollapse: () => void;
  className?: string;
  contentClassName?: string;
}

export function CollapsibleStreamBody({
  children,
  isStreaming,
  onCollapse,
  className,
  contentClassName,
}: CollapsibleStreamBodyProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followsOutputRef = useRef(true);

  useEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content || !isStreaming) return;

    const scrollToLatest = () => {
      if (followsOutputRef.current) viewport.scrollTop = viewport.scrollHeight;
    };
    const observer = new ResizeObserver(scrollToLatest);
    observer.observe(content);
    scrollToLatest();
    return () => observer.disconnect();
  }, [isStreaming]);

  return (
    <div
      className={cn(
        'flex min-h-0 flex-col overflow-hidden',
        isStreaming ? "h-[min(60vh,36rem)]" : "max-h-[min(60vh,36rem)]",
        className,
      )}
    >
      <div
        ref={viewportRef}
        className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain', contentClassName)}
        onScroll={(event) => {
          const viewport = event.currentTarget;
          followsOutputRef.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 24;
        }}
      >
        <div ref={contentRef}>{children}</div>
      </div>
      <div className="shrink-0 bg-background/95">
        <CollapseFooter onCollapse={onCollapse} />
      </div>
    </div>
  );
}
