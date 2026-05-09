'use client';

import { useState, useCallback } from 'react';
import { Button } from "@/components/ui/button";
import { Copy, Check, Rewind, SpinnerGap } from "@/components/ui/icon";
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';

const ACTION_BUTTON_CLASS = "inline-flex items-center gap-1 !p-1 text-xs text-muted-foreground/60 hover:text-muted-foreground h-auto";

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
    }
  }, [text]);

  return (
    <Button
      variant="ghost"
      onClick={handleCopy}
      className="inline-flex items-center gap-1 !p-2 text-xs text-muted-foreground/60 hover:text-muted-foreground h-auto"
      title="Copy"
    >
      {copied ? (
        <Check size={12} className="text-status-success-foreground" />
      ) : (
        <Copy size={12} />
      )}
    </Button>
  );
}

interface RollbackPreview {
  deletedCount: number;
}

export function RollbackButton({
  sessionId,
  rowid,
  onRollback,
}: {
  sessionId: string;
  rowid: number;
  onRollback: (keepUpToRowid: number, promptToRestore?: string | null) => void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<'idle' | 'preview' | 'loading' | 'done'>('idle');
  const [preview, setPreview] = useState<RollbackPreview | null>(null);

  const handleDryRun = useCallback(async () => {
    setState('loading');
    try {
      const res = await fetch('/api/chat/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, rowid, dryRun: true }),
      });
      const data = await res.json();
      if (data.success) {
        setPreview(data);
        setState('preview');
      } else {
        setState('idle');
      }
    } catch {
      setState('idle');
    }
  }, [sessionId, rowid]);

  const handleRollback = useCallback(async () => {
    setState('loading');
    try {
      const res = await fetch('/api/chat/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, rowid }),
      });
      const data = await res.json();
      if (data.success) {
        setState('done');
        onRollback(rowid, data.promptToRestore);
        setTimeout(() => setState('idle'), 3000);
      } else {
        setState('idle');
      }
    } catch {
      setState('idle');
    }
  }, [sessionId, rowid, onRollback]);

  if (state === 'done') {
    return (
      <span className="text-xs text-status-success-foreground">
        {t('messageList.rollbackDone' as TranslationKey)}
      </span>
    );
  }

  if (state === 'preview' && preview) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="text-xs text-muted-foreground">
          {t('messageList.rollbackPreview' as TranslationKey, { count: preview.deletedCount })}
        </span>
        <Button
          variant="link"
          size="xs"
          onClick={handleRollback}
          className="text-xs text-primary h-auto p-0"
        >
          {t('messageList.rollbackConfirm' as TranslationKey)}
        </Button>
        <Button
          variant="link"
          size="xs"
          onClick={() => setState('idle')}
          className="text-xs text-muted-foreground h-auto p-0"
        >
          {t('messageList.rollbackCancel' as TranslationKey)}
        </Button>
      </span>
    );
  }

  return (
    <Button
      variant="ghost"
      onClick={handleDryRun}
      disabled={state === 'loading'}
      className={ACTION_BUTTON_CLASS}
      title={t('messageList.rollbackToHere' as TranslationKey)}
    >
      {state === 'loading' ? (
        <SpinnerGap size={12} className="animate-spin" />
      ) : (
        <Rewind size={12} />
      )}
    </Button>
  );
}
