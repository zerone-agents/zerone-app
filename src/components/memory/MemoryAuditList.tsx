"use client";

import { useEffect, useRef, useState } from 'react';
import { Circle, SpinnerGap } from '@/components/ui/icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/hooks/useTranslation';
import { cn, parseDBDate } from '@/lib/utils';
import { MEMORY_AUDIT_EVENT_LIMIT } from '@/lib/memory/format';
import type { TranslationKey } from '@/i18n';

type MemoryScope = 'global' | 'user' | 'workspace';
type MemoryOperation = 'create' | 'update' | 'archive' | 'restore' | 'delete' | 'purge';
type MemoryActor = 'session' | 'summary' | 'dreaming' | 'ui';

interface AuditEvent {
  id: string;
  recordId: string | null;
  scope: MemoryScope;
  operation: MemoryOperation;
  actor: MemoryActor;
  workspacePath: string | null;
  beforeContent: string | null;
  afterContent: string | null;
  createdAt: string;
}

const OPERATION_DOT_CLASSES: Record<MemoryOperation, string> = {
  create: 'text-status-success',
  update: 'text-status-info',
  archive: 'text-status-warning',
  restore: 'text-status-success',
  delete: 'text-status-error',
  purge: 'text-status-error',
};

const OPERATION_KEYS: Record<MemoryOperation, TranslationKey> = {
  create: 'memory.audit.operation.create',
  update: 'memory.audit.operation.update',
  archive: 'memory.audit.operation.archive',
  restore: 'memory.audit.operation.restore',
  delete: 'memory.audit.operation.delete',
  purge: 'memory.audit.operation.purge',
};

const SCOPE_KEYS: Record<MemoryScope, TranslationKey> = {
  global: 'memory.footprints.target.memory',
  user: 'memory.footprints.target.user',
  workspace: 'memory.footprints.target.workspace',
};

const ACTOR_KEYS: Record<MemoryActor, TranslationKey> = {
  session: 'memory.footprints.source.session',
  summary: 'memory.footprints.source.summary',
  dreaming: 'memory.footprints.source.dreaming',
  ui: 'memory.audit.source.ui',
};

function eventContent(event: AuditEvent, purgedLabel: string): string {
  return event.afterContent ?? event.beforeContent ?? purgedLabel;
}

function TruncatedFootprintContent({ content, className }: { content: string; className: string }) {
  const contentRef = useRef<HTMLParagraphElement>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  return <Tooltip>
    <TooltipTrigger asChild>
      <p
        ref={contentRef}
        className={className}
        onMouseEnter={() => {
          const element = contentRef.current;
          setIsTruncated(!!element && element.scrollWidth > element.clientWidth);
        }}
      >
        {content}
      </p>
    </TooltipTrigger>
    {isTruncated && <TooltipContent side="top" className="max-w-md whitespace-pre-wrap text-xs">{content}</TooltipContent>}
  </Tooltip>;
}

function WorkspacePath({ path }: { path: string }) {
  const prefixRef = useRef<HTMLSpanElement>(null);
  const suffixRef = useRef<HTMLSpanElement>(null);
  const [isTruncated, setIsTruncated] = useState(false);
  const separatorIndex = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const prefix = separatorIndex >= 0 ? path.slice(0, separatorIndex + 1) : '';
  const suffix = separatorIndex >= 0 ? path.slice(separatorIndex + 1) : path;

  return <Tooltip>
    <TooltipTrigger asChild>
      <span
        className="flex max-w-2xs min-w-0 font-mono"
        onMouseEnter={() => {
          const prefixElement = prefixRef.current;
          const suffixElement = suffixRef.current;
          setIsTruncated(
            (!!prefixElement && prefixElement.scrollWidth > prefixElement.clientWidth)
            || (!!suffixElement && suffixElement.scrollWidth > suffixElement.clientWidth),
          );
        }}
      >
        {prefix && <span ref={prefixRef} className="min-w-0 flex-1 truncate">{prefix}</span>}
        <span ref={suffixRef} className="max-w-[60%] shrink-0 truncate">{suffix}</span>
      </span>
    </TooltipTrigger>
    {isTruncated && (
      <TooltipContent side="bottom" className="max-w-lg break-all font-mono text-xs">
        {path}
      </TooltipContent>
    )}
  </Tooltip>;
}

export function MemoryAuditList() {
  const { locale, t } = useTranslation();
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/memory/audit?limit=${MEMORY_AUDIT_EVENT_LIMIT}`, { signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? t('memory.audit.loadFailed'));
        setEvents(body.events);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [t]);

  if (loading) return <div className="flex justify-center py-8"><SpinnerGap className="animate-spin" /></div>;
  if (error) return <p className="text-xs text-destructive">{error}</p>;
  if (!events.length) return <p className="py-8 text-sm italic text-muted-foreground">{t('memory.footprints.empty')}</p>;

  return <div className="h-full overflow-auto px-1">
    <ol className="ml-2 border-l border-border">
      {events.map((event) => {
        const content = eventContent(event, t('memory.audit.contentPurged'));
        const isRemoved = event.operation === 'delete' || event.operation === 'purge';
        const isArchived = event.operation === 'archive';
        const date = parseDBDate(event.createdAt);
        return <li className="relative pb-5 pl-6 last:pb-0" key={event.id}>
          <Circle
            aria-hidden
            size={12}
            weight="fill"
            className={cn('absolute -left-[6.5px] top-3', OPERATION_DOT_CLASSES[event.operation])}
          />
          <div className="min-w-0">
            <TruncatedFootprintContent
              content={content}
              className={cn(
                'truncate rounded-md bg-muted/45 px-3 py-2 text-sm',
                (isArchived || isRemoved) && 'text-muted-foreground/60',
                isRemoved && 'line-through',
              )}
            />
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 pt-2 text-xs text-muted-foreground">
              <span>{t(SCOPE_KEYS[event.scope])}</span>
              {event.scope === 'workspace' && event.workspacePath && <><span aria-hidden>·</span><WorkspacePath path={event.workspacePath} /></>}
              <span aria-hidden>·</span>
              <span>{t(ACTOR_KEYS[event.actor])}</span>
              <span aria-hidden>·</span>
              <span>{t(OPERATION_KEYS[event.operation])}</span>
              <span aria-hidden>·</span>
              <time dateTime={event.createdAt}>
                {new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
                  month: 'numeric',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                }).format(date)}
              </time>
            </div>
          </div>
        </li>;
      })}
    </ol>
    {events.length === MEMORY_AUDIT_EVENT_LIMIT && (
      <p className="py-5 text-center text-xs text-muted-foreground">
        {t('memory.audit.olderHidden')}
      </p>
    )}
  </div>;
}
