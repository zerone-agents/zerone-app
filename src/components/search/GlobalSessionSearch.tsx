'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { MagnifyingGlass, SpinnerGap } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import { usePanel } from '@/hooks/usePanel';

interface SearchResult {
  sessionId: string;
  title: string;
  workingDirectory: string;
  projectName: string;
  updatedAt: string;
  messageId: string | null;
  snippet: string;
  matchCount: number;
  titleMatch: boolean;
}

function compactSnippet(value: string, query: string): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const at = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  const start = Math.max(0, at - 70);
  const end = Math.min(text.length, Math.max(at + query.length + 90, 180));
  return `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  if (!needle) return text;
  const expression = new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return text.split(expression).map((part, index) =>
    part.toLocaleLowerCase() === needle.toLocaleLowerCase() ? (
      <mark key={index} className="rounded-[1px] bg-primary/20 px-0.5 text-inherit">{part}</mark>
    ) : part
  );
}

export function GlobalSessionSearch() {
  const router = useRouter();
  const { t } = useTranslation();
  const { sessionId, confirmPreviewNavigation } = usePanel();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState(0);
  const [indexStatus, setIndexStatus] = useState<'ready' | 'building' | 'failed'>('ready');
  const inputRef = useRef<HTMLInputElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setResults([]);
    setSelected(0);
  }, []);

  useEffect(() => {
    const openSearch = () => setOpen(true);
    const keydown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === 'k') {
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('open-global-session-search', openSearch);
    window.addEventListener('keydown', keydown, true);
    return () => {
      window.removeEventListener('open-global-session-search', openSearch);
      window.removeEventListener('keydown', keydown, true);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const response = await fetch(`/api/search/sessions?q=${encodeURIComponent(query.trim())}`, { signal: controller.signal });
        if (!response.ok) throw new Error('search failed');
        const data = await response.json();
        setResults(data.results ?? []);
        setIndexStatus(data.indexStatus?.status ?? 'ready');
        setSelected(0);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) setResults([]);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, query ? 150 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const navigate = useCallback((result: SearchResult) => {
    if (result.sessionId !== sessionId && !confirmPreviewNavigation()) return;
    const target = result.messageId ? `?message=${encodeURIComponent(result.messageId)}` : '';
    close();
    router.push(`/chat/${result.sessionId}${target}`);
  }, [close, router, sessionId, confirmPreviewNavigation]);

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <DialogContent
        showCloseButton={false}
        className="top-[22%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-2xl"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <DialogTitle className="sr-only">{t('search.global.title')}</DialogTitle>
        <div className="relative border-b">
          <MagnifyingGlass className="absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground" size={18} />
          <Input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('search.global.placeholder')}
            className="h-12 rounded-none border-0 pl-11 pr-10 text-sm shadow-none focus-visible:ring-0"
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setSelected((value) => Math.min(value + 1, results.length - 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setSelected((value) => Math.max(value - 1, 0));
              } else if (event.key === 'Enter' && results[selected]) {
                event.preventDefault();
                navigate(results[selected]);
              }
            }}
          />
          {loading && <SpinnerGap className="absolute right-4 top-1/2 -translate-y-1/2 animate-spin text-muted-foreground" size={16} />}
        </div>
        <div className="max-h-[420px] overflow-y-auto p-1.5">
          {indexStatus !== 'ready' && (
            <p className="mx-1.5 mb-1.5 rounded bg-status-warning/10 px-2.5 py-2 text-xs text-status-warning-foreground">
              {indexStatus === 'building' ? t('search.indexBuilding') : t('search.indexUnavailable')}
            </p>
          )}
          {!loading && results.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-muted-foreground">
              {query.trim() ? t('search.noResults') : t('search.global.empty')}
            </p>
          ) : results.map((result, index) => (
            <button
              key={result.sessionId}
              type="button"
              className={cn('block w-full rounded-md px-3 py-2 text-left', index === selected ? 'bg-accent' : 'hover:bg-accent/60')}
              onMouseEnter={() => setSelected(index)}
              onClick={() => navigate(result)}
            >
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                  <HighlightedText text={result.title} query={query} />
                </span>
                {result.matchCount > 0 && <span className="shrink-0 text-[11px] text-muted-foreground">{t('search.matches', { count: result.matchCount })}</span>}
              </div>
              <div className="mt-0.5 truncate text-xs text-muted-foreground">{result.projectName || t('search.noWorkspace')}</div>
              {result.snippet && query.trim() && (
                <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                  <HighlightedText text={compactSnippet(result.snippet, query.trim())} query={query} />
                </div>
              )}
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
