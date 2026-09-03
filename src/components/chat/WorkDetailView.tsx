'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowLeft } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { CollapseFooter } from '@/components/ai-elements/collapse-footer';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';

interface WorkDetailContextValue {
  host: HTMLDivElement | null;
  stack: string[];
  open: (id: string) => void;
  back: () => void;
  closeAll: () => void;
}

const WorkDetailContext = createContext<WorkDetailContextValue | null>(null);

export function WorkDetailProvider({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [stack, setStack] = useState<string[]>([]);
  const conversationScrollTopRef = useRef<number | null>(null);

  const getConversationViewport = useCallback(
    () => host?.closest<HTMLElement>('[role="log"]') ?? null,
    [host],
  );

  const open = useCallback((id: string) => {
    setStack((current) => {
      if (current.at(-1) === id) return current;
      if (current.length === 0) {
        conversationScrollTopRef.current = getConversationViewport()?.scrollTop ?? null;
      }
      const existingIndex = current.indexOf(id);
      return existingIndex >= 0 ? current.slice(0, existingIndex + 1) : [...current, id];
    });
  }, [getConversationViewport]);

  const back = useCallback(() => {
    setStack((current) => current.slice(0, -1));
  }, []);

  const closeAll = useCallback(() => {
    setStack([]);
    const savedScrollTop = conversationScrollTopRef.current;
    conversationScrollTopRef.current = null;
    if (savedScrollTop === null) return;
    requestAnimationFrame(() => {
      const viewport = getConversationViewport();
      if (viewport) viewport.scrollTop = savedScrollTop;
    });
  }, [getConversationViewport]);

  useEffect(() => {
    if (stack.length === 0) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (stack.length > 1) back();
      else closeAll();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [back, closeAll, stack.length]);

  const value = useMemo(
    () => ({ host, stack, open, back, closeAll }),
    [back, closeAll, host, open, stack],
  );

  return (
    <WorkDetailContext.Provider value={value}>
      <div className="contents" inert={stack.length > 0 ? true : undefined}>
        {children}
      </div>
      <div ref={setHost} data-testid="work-detail-host" />
    </WorkDetailContext.Provider>
  );
}

export function useCloseWorkDetails() {
  const context = useContext(WorkDetailContext);
  return context?.closeAll;
}

interface WorkDetailViewProps {
  title: ReactNode;
  children: ReactNode;
  isStreaming?: boolean;
  contentClassName?: string;
  showContentGuide?: boolean;
}

export function useWorkDetailTrigger() {
  const context = useContext(WorkDetailContext);
  const id = useId();
  return {
    id,
    open: () => context?.open(id),
    close: () => context?.closeAll(),
    isOpen: context?.stack.includes(id) ?? false,
  };
}

interface ControlledWorkDetailViewProps extends WorkDetailViewProps {
  detailId: string;
}

export function ControlledWorkDetailView({ detailId, ...props }: ControlledWorkDetailViewProps) {
  const context = useContext(WorkDetailContext);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followsOutputRef = useRef(true);
  const isInStack = context?.stack.includes(detailId) ?? false;
  const isActive = context?.stack.at(-1) === detailId;
  const depth = context?.stack.indexOf(detailId) ?? -1;
  const reduceMotion = useReducedMotion();
  const { t } = useTranslation();

  useEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content || !props.isStreaming || !isActive) return;
    const scrollToLatest = () => {
      if (followsOutputRef.current) viewport.scrollTop = viewport.scrollHeight;
    };
    const observer = new ResizeObserver(scrollToLatest);
    observer.observe(content);
    scrollToLatest();
    return () => observer.disconnect();
  }, [isActive, props.isStreaming]);

  if (!context || !context.host) return null;
  return createPortal(
    <AnimatePresence initial={false}>
      {isInStack && (
        <motion.section
          initial={reduceMotion ? false : { clipPath: 'inset(0 0 100% 0)', opacity: 0 }}
          animate={{ clipPath: 'inset(0 0 0% 0)', opacity: 1 }}
          exit={reduceMotion ? { opacity: 0 } : {
            clipPath: 'inset(0 0 100% 0)',
            opacity: 0,
            transition: { duration: 0.14, ease: 'easeIn' },
          }}
          transition={reduceMotion ? { duration: 0 } : { duration: 0.18, ease: 'easeOut' }}
          aria-hidden={!isActive}
          className={cn('absolute inset-0 z-20 min-h-0 bg-background', isActive ? 'flex flex-col' : 'hidden')}
          data-testid="work-detail-view"
        >
      <header className="mt-2 shrink-0 bg-background/95 backdrop-blur-sm">
        <div className="mx-auto w-full max-w-[840px] px-8">
          <div className="flex h-9 w-full max-w-[95%] items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 shrink-0 gap-1 px-2 text-muted-foreground hover:text-foreground"
              onClick={depth > 0 ? context.back : context.closeAll}
            >
              <ArrowLeft className="size-4" />
              <span>{t('common.back')}</span>
            </Button>
            <div className="min-w-0 flex-1 truncate px-2 font-sans text-sm">{props.title}</div>
          </div>
        </div>
      </header>
      <div
        ref={viewportRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3"
        onScroll={(event) => {
          const viewport = event.currentTarget;
          followsOutputRef.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 24;
        }}
      >
        <div ref={contentRef} className="mx-auto w-full max-w-[840px] px-8">
          <div
            className={cn(
              'w-full max-w-[95%]',
              props.showContentGuide !== false && 'ml-3 border-l-2 border-border/50 py-1 pl-3',
              props.contentClassName,
            )}
          >
            {props.children}
          </div>
        </div>
      </div>
      <footer className="mb-1 shrink-0 bg-background/95 backdrop-blur-sm">
        <div className="mx-auto w-full max-w-[840px] px-8">
          <div className="w-full max-w-[95%]">
            <CollapseFooter onCollapse={context.closeAll} />
          </div>
        </div>
      </footer>
        </motion.section>
      )}
    </AnimatePresence>,
    context.host,
  );
}
