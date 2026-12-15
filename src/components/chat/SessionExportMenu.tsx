'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { DownloadSimple, SpinnerGap } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/hooks/useTranslation';
import { showToast } from '@/hooks/useToast';
import { downloadSessionExport, type SessionExportFormat } from '@/lib/session-export-download';

/** Keyed by session ID in the toolbar so navigation cancels stale downloads. */
export function SessionExportMenu({ sessionId }: { sessionId: string }) {
  const { t, locale } = useTranslation();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);

  useLayoutEffect(() => () => { pending.current?.abort(); }, [sessionId]);

  const handleExport = async (format: SessionExportFormat) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      await downloadSessionExport({ sessionId, format, locale, signal: controller.signal });
    } catch {
      if (!controller.signal.aborted) showToast({ type: 'error', message: t('sessionExport.failed') });
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const label = t(busy ? 'sessionExport.exporting' : 'sessionExport.export');
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="text-muted-foreground hover:text-foreground"
              disabled={busy} aria-label={label} aria-busy={busy}>
              {busy ? <SpinnerGap size={16} className="animate-spin" /> : <DownloadSimple size={16} />}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem className="cursor-pointer data-[disabled]:cursor-default" disabled={busy} onSelect={() => { void handleExport('markdown'); }}>
          {t('sessionExport.markdown')}
        </DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer data-[disabled]:cursor-default" disabled={busy} onSelect={() => { void handleExport('json'); }}>
          {t('sessionExport.json')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <p className="px-2 py-1.5 text-xs leading-relaxed text-muted-foreground">{t('sessionExport.scopeNotice')}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
