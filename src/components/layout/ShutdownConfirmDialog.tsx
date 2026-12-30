'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';
import type {
  ShutdownProceedPromptPayload,
  ShutdownPromptPayload,
} from '@/types/electron';

function candidateKey(item: { processId: string; sessionId: string; generationId: string }): string {
  return `${item.processId}::${item.sessionId}::${item.generationId}`;
}

export function ShutdownConfirmDialog() {
  const { t } = useTranslation();
  const [prompt, setPrompt] = useState<ShutdownPromptPayload | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allowAutoResumeOnce, setAllowAutoResumeOnce] = useState(false);
  const [proceedPrompt, setProceedPrompt] = useState<ShutdownProceedPromptPayload | null>(null);
  // Strict single-response lock keyed by per-round `promptId` so:
  // - button `onClick` + Radix `onOpenChange(false)` / `Esc` send strictly 1 IPC;
  // - a re-prompted round (e.g. quit -> update_install) with a new `promptId`
  //   always renders and can be answered independently.
  const respondedPromptIdRef = useRef<string | null>(null);
  const activePromptIdRef = useRef<string | null>(null);
  // Monotonic sequence counter incremented on every prompt/clear/submit event
  // so a slow initial `getPending()` response can never clobber a newer prompt
  // or resurrect a cleared dialog.
  const eventSeqRef = useRef(0);

  const claimResponseOnce = useCallback((promptId: string): boolean => {
    if (respondedPromptIdRef.current === promptId) return false;
    respondedPromptIdRef.current = promptId;
    return true;
  }, []);

  const showConfirmPrompt = useCallback((payload: ShutdownPromptPayload) => {
    if (respondedPromptIdRef.current === payload.promptId) return;
    eventSeqRef.current += 1;
    // Same `promptId` resent (e.g. did-finish-load / getPending replay):
    // preserve the user's current checkbox and master-toggle selections.
    if (activePromptIdRef.current === payload.promptId) return;
    activePromptIdRef.current = payload.promptId;
    respondedPromptIdRef.current = null;
    const initial = new Set<string>();
    if (payload.autoResumeAvailable === true && payload.defaultSelectSafe) {
      for (const item of payload.candidates) {
        if (item.eligibleForAutoResume) initial.add(candidateKey(item));
      }
    }
    setSelected(initial);
    setAllowAutoResumeOnce(payload.autoResumeAvailable === true && payload.defaultSelectSafe);
    setProceedPrompt(null);
    setPrompt(payload);
  }, []);

  const showProceedPrompt = useCallback((payload: ShutdownProceedPromptPayload) => {
    if (respondedPromptIdRef.current === payload.promptId) return;
    eventSeqRef.current += 1;
    if (activePromptIdRef.current === payload.promptId) return;
    activePromptIdRef.current = payload.promptId;
    respondedPromptIdRef.current = null;
    setPrompt(null);
    setProceedPrompt(payload);
  }, []);

  useEffect(() => {
    const api = window.electronAPI?.shutdown;
    if (!api) return;

    let cancelled = false;
    const unsubPrompt = api.onPrompt(showConfirmPrompt);
    const unsubProceed = api.onProceedPrompt(showProceedPrompt);
    const clearAll = () => {
      eventSeqRef.current += 1;
      activePromptIdRef.current = null;
      respondedPromptIdRef.current = null;
      setPrompt(null);
      setProceedPrompt(null);
      setSelected(new Set());
      setAllowAutoResumeOnce(false);
    };
    const unsubClear = typeof api.onClear === 'function' ? api.onClear(clearAll) : () => {};

    // Pull any pending prompt that fired before AppShell/AuthGuard mounted;
    // if main has no pending prompt, clear any stale overlay left over from hide.
    // Guard with `eventSeqRef` so stale responses cannot overwrite newer events.
    if (typeof api.getPending === 'function') {
      const reqSeq = eventSeqRef.current;
      void api.getPending().then((pending) => {
        if (cancelled || eventSeqRef.current !== reqSeq) return;
        if (!pending) {
          clearAll();
          return;
        }
        if (pending.kind === 'confirm') showConfirmPrompt(pending.payload);
        else showProceedPrompt(pending.payload);
      }).catch(() => {});
    }

    return () => {
      cancelled = true;
      unsubPrompt();
      unsubProceed();
      unsubClear();
    };
  }, [showConfirmPrompt, showProceedPrompt]);

  const toggleCandidate = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleConfirm = async () => {
    if (!prompt) return;
    const current = prompt;
    if (!claimResponseOnce(current.promptId)) return;
    eventSeqRef.current += 1;
    activePromptIdRef.current = null;
    const approvedKeys: Array<{ processId: string; sessionId: string; generationId: string }> = [];
    const vetoedKeys: Array<{ processId: string; sessionId: string; generationId: string }> = [];

    const autoAvailable = current.autoResumeAvailable === true;
    const allowAll = autoAvailable && allowAutoResumeOnce;
    for (const item of current.candidates) {
      const ref = { processId: item.processId, sessionId: item.sessionId, generationId: item.generationId };
      if (!item.eligibleForAutoResume) continue;
      if (allowAll && selected.has(candidateKey(item))) {
        approvedKeys.push(ref);
      } else {
        vetoedKeys.push(ref);
      }
    }

    setPrompt(null);
    await window.electronAPI?.shutdown?.respond({
      promptId: current.promptId,
      shutdownId: current.shutdownId,
      action: 'confirm',
      approvedKeys: allowAll ? approvedKeys : [],
      vetoedKeys,
      allowAutoResume: allowAll && approvedKeys.length > 0,
    });
  };

  const handleCancel = async () => {
    if (!prompt) return;
    const current = prompt;
    if (!claimResponseOnce(current.promptId)) return;
    eventSeqRef.current += 1;
    activePromptIdRef.current = null;
    setPrompt(null);
    await window.electronAPI?.shutdown?.respond({
      promptId: current.promptId,
      shutdownId: current.shutdownId,
      action: 'cancel',
      approvedKeys: [],
      vetoedKeys: [],
      allowAutoResume: false,
    });
  };

  const handleProceedDecision = async (choice: 'proceed' | 'cancel') => {
    if (!proceedPrompt) return;
    const current = proceedPrompt;
    if (!claimResponseOnce(current.promptId)) return;
    eventSeqRef.current += 1;
    activePromptIdRef.current = null;
    setProceedPrompt(null);
    await window.electronAPI?.shutdown?.respondProceed({
      promptId: current.promptId,
      shutdownId: current.shutdownId,
      choice,
    });
  };

  const blockReasonLabel = (reason: string | null): string => {
    if (!reason) return t('shutdown.ineligible');
    const key = `shutdown.block.${reason}` as TranslationKey;
    return t(key);
  };

  return (
    <>
      <AlertDialog open={prompt !== null} onOpenChange={(open) => { if (!open) void handleCancel(); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {prompt ? t(`shutdown.title.${prompt.intent}` as TranslationKey) : ''}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {prompt ? t(`shutdown.desc.${prompt.intent}` as TranslationKey) : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {prompt && prompt.candidates.some(c => c.eligibleForAutoResume) && (
            <label className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-xs text-foreground">
              <input
                type="checkbox"
                disabled={prompt.autoResumeAvailable !== true}
                checked={prompt.autoResumeAvailable === true && allowAutoResumeOnce}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setAllowAutoResumeOnce(checked);
                  if (checked) {
                    setSelected(new Set(
                      prompt.candidates
                        .filter(c => c.eligibleForAutoResume)
                        .map(candidateKey),
                    ));
                  } else {
                    setSelected(new Set());
                  }
                }}
              />
              <span>{t('shutdown.allowAutoResumeOnce')}</span>
            </label>
          )}

          {prompt && prompt.candidates.length > 0 && (
            <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
              {prompt.candidates.map((item) => {
                const key = candidateKey(item);
                const disabled = prompt.autoResumeAvailable !== true
                  || !item.eligibleForAutoResume
                  || !allowAutoResumeOnce;
                const checked = !disabled && selected.has(key);
                return (
                  <label
                    key={key}
                    className={`flex items-center justify-between gap-2 rounded-md border border-border/50 px-3 py-2 text-xs ${disabled ? 'opacity-60' : 'cursor-pointer hover:bg-muted/40'}`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        disabled={disabled}
                        checked={checked}
                        onChange={() => toggleCandidate(key)}
                      />
                      <span className="truncate font-medium text-foreground">{item.title}</span>
                    </span>
                    {!item.eligibleForAutoResume && (
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {blockReasonLabel(item.blockReason)}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => void handleCancel()}>
              {t('shutdown.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleConfirm()}>
              {prompt ? t(`shutdown.confirm.${prompt.intent}` as TranslationKey) : ''}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={proceedPrompt !== null} onOpenChange={(open) => { if (!open) void handleProceedDecision('cancel'); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('shutdown.proceedTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('shutdown.proceedDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => void handleProceedDecision('cancel')}>
              {t('shutdown.proceedCancel')}
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleProceedDecision('proceed')}>
              {t('shutdown.proceedConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
