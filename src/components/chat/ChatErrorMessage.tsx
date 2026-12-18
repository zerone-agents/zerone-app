'use client';

import { AppLink } from '@/components/layout/AppLink';
import { WarningCircle } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { chatErrorSummary, getChatErrorPresentation } from '@/lib/chat-error-display';

/** The same locale-aware presentation for live and persisted errors. */
export function ChatErrorMessage({ content }: { content: string }) {
  const { t } = useTranslation();
  const presentation = getChatErrorPresentation(content, t);
  const summary = chatErrorSummary(presentation.text, t);
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-status-error-border bg-status-error-muted/30 px-3 py-2 text-sm text-status-error-foreground">
      <WarningCircle size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0">
        {summary ? (
          <details key={content}>
            <summary className="cursor-pointer break-words">
              {summary} <span className="text-xs underline underline-offset-2">{t('chat.error.details')}</span>
            </summary>
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">{presentation.text}</pre>
          </details>
        ) : <span className="whitespace-pre-wrap break-words">{presentation.text}</span>}
        {presentation.providerDiagnostics && (
          <AppLink href="/settings#providers" className="mt-2 block underline underline-offset-2">
            {t('chat.error.providerDiagnosticsLabel')}
          </AppLink>
        )}
      </div>
    </div>
  );
}
