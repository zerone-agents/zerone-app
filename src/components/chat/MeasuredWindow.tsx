'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useStickToBottomContext } from 'use-stick-to-bottom';

const OVERSCAN_PX = 600;
const measurements = new Map<string, number>();
const MAX_MEASUREMENTS = 2000;

function remember(id: string, height: number): void {
  measurements.delete(id);
  measurements.set(id, height);
  if (measurements.size > MAX_MEASUREMENTS) measurements.delete(measurements.keys().next().value!);
}

/** Keeps the addressable row and its measured geometry, not its expensive off-screen subtree. */
export function MeasuredWindow({ children, cacheKey, id, className, pinned = false, onMount }: {
  children: ReactNode | (() => ReactNode);
  cacheKey: string;
  id?: string;
  className?: string;
  pinned?: boolean;
  onMount?: () => void | (() => void);
}) {
  const { scrollRef } = useStickToBottomContext();
  const elementRef = useRef<HTMLDivElement>(null);
  const [placeholderHeight, setPlaceholderHeight] = useState(() => measurements.get(cacheKey) ?? 160);
  const height = useRef(placeholderHeight);
  const [nearViewport, setNearViewport] = useState(false);
  const mounted = pinned || nearViewport;

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      const frame = requestAnimationFrame(() => setNearViewport(true));
      return () => cancelAnimationFrame(frame);
    }
    const observer = new IntersectionObserver(([entry]) => {
      // Do not remove a focused control or the user's current text selection.
      const selection = window.getSelection();
      const interacting = element.contains(document.activeElement)
        || (!!selection && !selection.isCollapsed && selection.containsNode(element, true));
      setPlaceholderHeight(height.current);
      setNearViewport(entry.isIntersecting || interacting);
    }, { root: scrollRef.current, rootMargin: `${OVERSCAN_PX}px 0px` });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRef]);

  useLayoutEffect(() => {
    const element = elementRef.current, root = scrollRef.current;
    if (!mounted || !element || !root) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const previous = height.current;
      height.current = rect.height;
      remember(cacheKey, rect.height);
      // Correct only rows wholly above the viewport. Native anchoring is disabled on these rows.
      if (previous !== rect.height && rect.bottom <= root.getBoundingClientRect().top) {
        root.scrollTop += rect.height - previous;
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [mounted, cacheKey, scrollRef]);

  useEffect(() => {
    if (mounted) return onMount?.();
  }, [mounted, onMount]);

  return <div ref={elementRef} id={id} className={className} data-message-window={mounted ? 'mounted' : 'placeholder'}
    style={{ overflowAnchor: 'none', ...(!mounted ? { height: placeholderHeight } : {}) }}>
    {mounted ? (typeof children === 'function' ? children() : children) : null}
  </div>;
}
