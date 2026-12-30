'use client';

import { useCallback, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { SpinnerGap, WarningCircle } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';
import type { ChatInterruptionState } from '@/lib/chat-interruption';
import { autoResumeSkipKey, continuationErrorKey, shouldRefreshAfterContinuationError } from '@/lib/continuation-error';

interface ChatInterruptionBannerProps {
  sessionId: string;
  interruption: ChatInterruptionState;
  /** A continuation was accepted by the server (started or already in progress). */
  onContinued: () => void;
  /** Re-read the authoritative interruption state (e.g. stale/completed parent). */
  onRefresh: () => void;
}

/**
 * Recovery surface for a durably interrupted turn.
 *
 * The continue request always carries the exact `expectedGenerationId`; the
 * server dedups by (session, parent generation) claim, and the in-flight ref
 * plus disabled button make repeated clicks idempotent on the client too.
 * 409 responses keep the banner visible and explain why the task was not
 * resumed and what to do next instead of pretending the fragment is final.
 */
export function ChatInterruptionBanner({
  sessionId,
  interruption,
  onContinued,
  onRefresh,
}: ChatInterruptionBannerProps) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null);
  const inFlightRef = useRef(false);

  const handleContinue = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setPending(true);
    setErrorKey(null);
    try {
      const response = await fetch('/api/chat/continue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          expectedGenerationId: interruption.generationId,
          source: 'manual',
        }),
      });
      const data = await response.json().catch(() => null) as { code?: string } | null;
      if (response.ok) {
        onContinued();
        return;
      }
      const code = data?.code;
      setErrorKey(continuationErrorKey(code, { hasPartialOutput: interruption.hasPartialOutput }));
      if (shouldRefreshAfterContinuationError(code)) onRefresh();
    } catch {
      setErrorKey('chat.interruption.error.generic');
    } finally {
      inFlightRef.current = false;
      setPending(false);
    }
  }, [sessionId, interruption.generationId, interruption.hasPartialOutput, onContinued, onRefresh]);

  // Only claim "partial output" when assistant text actually exists; other
  // manual-verification cases keep the generic not-auto-resumed explanation.
  const needsReview = interruption.hasPartialOutput;
  const skipReasonKey = autoResumeSkipKey(interruption.autoResumeStatus);

  return (
    <div
      data-testid="chat-interruption-banner"
      className="mx-auto mb-2 flex w-full max-w-[840px] items-start gap-3 rounded-lg border border-border/60 bg-muted/40 px-4 py-3"
    >
      <WarningCircle size={18} className="mt-0.5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-sm font-medium">{t('chat.interruption.title')}</p>
        <p className="text-xs text-muted-foreground">
          {t(needsReview ? 'chat.interruption.partialDescription' : 'chat.interruption.description')}
        </p>
        {skipReasonKey && (
          <p className="text-xs text-muted-foreground">{t(skipReasonKey)}</p>
        )}
        {interruption.claimNeedsManualVerification && (
          <p data-testid="chat-interruption-uncertain-hint" className="text-xs text-muted-foreground">
            {t('chat.interruption.uncertainHint')}
          </p>
        )}
        {errorKey && (
          <p role="alert" className="text-xs text-muted-foreground">{t(errorKey)}</p>
        )}
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="shrink-0"
        onClick={handleContinue}
        disabled={pending}
        data-testid="chat-interruption-continue"
      >
        {pending && <SpinnerGap size={14} className="animate-spin" />}
        {t(pending ? 'chat.interruption.continuing' : 'chat.interruption.continue')}
      </Button>
    </div>
  );
}
