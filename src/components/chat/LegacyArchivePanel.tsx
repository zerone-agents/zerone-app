'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';
import type { HistoryItem } from '@/lib/session-store/types';
import type { TranslationKey } from '@/i18n';

export function LegacyArchivePanel({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const version = useRef(0);
  const invalidate = useCallback(() => { version.current++; }, []);
  useEffect(() => {
    invalidate(); setOpen(false); setItems([]); setNext(0); setError(null); setBusy(false);
    return invalidate;
  }, [sessionId, invalidate]);
  async function load(offset: number) {
    const request = version.current;
    setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/chat/sessions/${encodeURIComponent(sessionId)}/legacy?offset=${offset}`);
      if (request !== version.current) return;
      if (!response.ok) { setError(response.status === 409 ? 'legacy.notReady' : 'legacy.archiveFailed'); return; }
      const body = await response.json() as { items: HistoryItem[]; nextOffset: number | null };
      if (request !== version.current) return;
      setItems(previous => offset === 0 ? body.items : [...previous,...body.items]); setNext(body.nextOffset);
    } catch { if (request === version.current) setError('legacy.archiveFailed'); }
    finally { if (request === version.current) setBusy(false); }
  }
  return <section className="shrink-0 border-b border-border/30 px-4 py-2 text-left">
    <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => { setOpen(!open); if (!open && items.length === 0) void load(0); }}>{t('legacy.archive')}</Button>
    {open && <div className="max-h-72 space-y-3 overflow-auto py-3">
      <p className="text-sm text-muted-foreground">{t('legacy.description')}</p>
      {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
      {!busy && !error && items.length === 0 && <p className="text-sm">{t('legacy.empty')}</p>}
      {items.map(item => <article key={item.id} className="rounded-md border border-border p-3">
        <p className="mb-2 text-xs text-muted-foreground">{t('legacy.entry')}</p>
        {item.blocks.map((block,index) => <pre key={index} className="whitespace-pre-wrap break-words text-sm">{typeof block === 'string' ? block : JSON.stringify(block,null,2)}</pre>)}
      </article>)}
      {busy ? <p role="status" className="text-sm">{t('common.loading')}</p>
        : error ? <Button variant="outline" size="sm" onClick={() => void load(next ?? 0)}>{t('legacy.retry')}</Button>
        : next !== null && <Button variant="outline" size="sm" onClick={() => void load(next)}>{t('legacy.more')}</Button>}
    </div>}
  </section>;
}
