'use client';

import { useState, useCallback, useEffect } from 'react';
import { useAppRouter } from '@/hooks/useAppRouter';
import { useScopedNavigationRequest } from '@/hooks/useScopedNavigationRequest';
import { notifySessionCreated } from '@/lib/session-list-events';
import { Button } from "@/components/ui/button";
import { Copy, Check, Rewind, SpinnerGap, ThumbsUp, ThumbsDown, GitFork } from "@/components/ui/icon";
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';
import type { MessageIdentity } from '@/lib/session-store/types';

const ACTION_BUTTON_CLASS = "inline-flex items-center gap-1 !p-1.5 text-xs text-muted-foreground hover:text-muted-foreground h-auto";

export function FeedbackButtons({
  sessionId,
  sources,
  feedback,
  onChange,
}: {
  sessionId: string;
  sources: MessageIdentity[];
  feedback?: 'positive' | 'negative' | null;
  onChange: (feedback: 'positive' | 'negative' | null) => void;
}) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);

  const handleClick = useCallback(async (value: 'positive' | 'negative') => {
    const next = feedback === value ? null : value;
    setLoading(true);
    try {
      const res = await fetch('/api/chat/messages', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, sources, attributes: { feedback: next } }),
      });
      if (res.ok) {
        onChange(next);
      }
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  }, [sessionId, sources, feedback, onChange]);

  return (
    <>
      <Button
        variant="ghost"
        onClick={() => handleClick('positive')}
        disabled={loading}
        className={ACTION_BUTTON_CLASS}
        title={t('messageList.like')}
        aria-label={t('messageList.like')}
        aria-pressed={feedback === 'positive'}
      >
        <ThumbsUp
          size={12}
          weight={feedback === 'positive' ? 'fill' : undefined}
          className={feedback === 'positive' ? 'text-primary' : undefined}
        />
      </Button>
      <Button
        variant="ghost"
        onClick={() => handleClick('negative')}
        disabled={loading}
        className={ACTION_BUTTON_CLASS}
        title={t('messageList.dislike')}
        aria-label={t('messageList.dislike')}
        aria-pressed={feedback === 'negative'}
      >
        <ThumbsDown
          size={12}
          weight={feedback === 'negative' ? 'fill' : undefined}
          className={feedback === 'negative' ? 'text-destructive' : undefined}
        />
      </Button>
    </>
  );
}

export function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  }, [text]);

  return (
    <Button
      variant="ghost"
      onClick={handleCopy}
      className={ACTION_BUTTON_CLASS}
      title={t('messageList.copy')}
      aria-label={t('messageList.copy')}
    >
      {copied ? (
        <Check size={12} className="text-status-success-foreground" />
      ) : (
        <Copy size={12} />
      )}
    </Button>
  );
}

export function ForkButton({
  sessionId,
  source,
}: {
  sessionId: string;
  source: MessageIdentity;
}) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const startNavigationRequest = useScopedNavigationRequest(sessionId);
  const [state, setState] = useState<'idle' | 'loading'>('idle');

  useEffect(() => {
    setState('idle');
  }, [sessionId]);

  const handleFork = useCallback(async () => {
    const request = startNavigationRequest({ operation: 'push', pathPrefix: '/chat/' });
    if (!request) return;
    setState('loading');
    try {
      const res = await fetch('/api/chat/fork', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, source }),
        signal: request.signal,
      });
      if (!request.isActive()) return;
      const data = await res.json();
      if (!request.isActive()) return;
      if (data.success && data.newSessionId) {
        notifySessionCreated();
        if (!router.push(`/chat/${data.newSessionId}`, { approval: request.approval })) setState('idle');
      } else {
        setState('idle');
      }
    } catch {
      if (request.isActive()) setState('idle');
    } finally {
      request.dispose();
    }
  }, [sessionId, source, router, startNavigationRequest]);

  return (
    <Button
      variant="ghost"
      onClick={handleFork}
      disabled={state === 'loading'}
      className={ACTION_BUTTON_CLASS}
      title={t('messageList.forkFromHere' as TranslationKey)}
    >
      {state === 'loading' ? (
        <SpinnerGap size={12} className="animate-spin" />
      ) : (
        <GitFork size={12} className="rotate-90" />
      )}
    </Button>
  );
}

interface RollbackPreview {
  deletedCount: number;
}

export function RollbackButton({
  sessionId,
  source,
  onRollback,
}: {
  sessionId: string;
  source: MessageIdentity;
  onRollback: (promptToRestore?: string | null) => void;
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
        body: JSON.stringify({ sessionId, source, dryRun: true }),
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
  }, [sessionId, source]);

  const handleRollback = useCallback(async () => {
    setState('loading');
    try {
      const res = await fetch('/api/chat/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, source }),
      });
      const data = await res.json();
      if (data.success) {
        setState('done');
        onRollback(data.promptToRestore);
        setTimeout(() => setState('idle'), 3000);
      } else {
        setState('idle');
      }
    } catch {
      setState('idle');
    }
  }, [sessionId, source, onRollback]);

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
          {t('messageList.rollbackPreview' as TranslationKey)}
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
