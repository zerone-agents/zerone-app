'use client';

import { useEffect, useState } from 'react';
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

  useEffect(() => {
    const api = window.electronAPI?.shutdown;
    if (!api) return;

    const unsubPrompt = api.onPrompt((payload) => {
      const initial = new Set<string>();
      if (payload.defaultSelectSafe) {
        for (const item of payload.candidates) {
          if (item.eligibleForAutoResume) initial.add(candidateKey(item));
        }
      }
      setSelected(initial);
      setAllowAutoResumeOnce(payload.defaultSelectSafe);
      setPrompt(payload);
    });

    const unsubProceed = api.onProceedPrompt((payload) => {
      setPrompt(null);
      setProceedPrompt(payload);
    });

    return () => {
      unsubPrompt();
      unsubProceed();
    };
  }, []);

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
    const isQuit = prompt.intent === 'quit';
    const approvedKeys: Array<{ processId: string; sessionId: string; generationId: string }> = [];
    const vetoedKeys: Array<{ processId: string; sessionId: string; generationId: string }> = [];

    for (const item of prompt.candidates) {
      const ref = { processId: item.processId, sessionId: item.sessionId, generationId: item.generationId };
      if (!item.eligibleForAutoResume) continue;
      const checked = selected.has(candidateKey(item));
      if (checked && (!isQuit || allowAutoResumeOnce)) {
        approvedKeys.push(ref);
      } else {
        vetoedKeys.push(ref);
      }
    }

    const current = prompt;
    setPrompt(null);
    await window.electronAPI?.shutdown?.respond({
      shutdownId: current.shutdownId,
      action: 'confirm',
      approvedKeys,
      vetoedKeys,
      allowAutoResume: isQuit ? (allowAutoResumeOnce && approvedKeys.length > 0) : approvedKeys.length > 0,
    });
  };

  const handleCancel = async () => {
    if (!prompt) return;
    const current = prompt;
    setPrompt(null);
    await window.electronAPI?.shutdown?.respond({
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
    setProceedPrompt(null);
    await window.electronAPI?.shutdown?.respondProceed({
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

          {prompt && prompt.intent === 'quit' && prompt.candidates.some(c => c.eligibleForAutoResume) && (
            <label className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={allowAutoResumeOnce}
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
                const disabled = !item.eligibleForAutoResume || (prompt.intent === 'quit' && !allowAutoResumeOnce);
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
