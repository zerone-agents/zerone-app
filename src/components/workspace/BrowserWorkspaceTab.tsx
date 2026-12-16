'use client';

import { useId } from 'react';
import { Globe } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { translate, type TranslationKey } from '@/i18n';

export function BrowserWorkspaceTab() {
  const { locale } = useTranslation();
  const descriptionId = useId();
  const t = (key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params);

  return (
    <section
      aria-label={t('workspace.browserEmptyTitle')}
      aria-describedby={descriptionId}
      className="flex h-full min-h-0 flex-1 items-center justify-center overflow-auto p-6"
    >
      <div className="max-w-sm text-center">
        <span className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Globe size={22} />
        </span>
        <h2 className="text-base font-medium text-foreground">{t('workspace.browserEmptyTitle')}</h2>
        <p id={descriptionId} className="mt-2 text-sm leading-6 text-muted-foreground">
          {t('workspace.browserEmptyDescription')}
        </p>
      </div>
    </section>
  );
}
