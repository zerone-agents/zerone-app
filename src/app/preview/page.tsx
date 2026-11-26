'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { SpinnerGap } from '@/components/ui/icon';
import { PreviewStandalone } from '@/components/preview/PreviewStandalone';
import { useTranslation } from '@/hooks/useTranslation';

function PreviewContent() {
  const searchParams = useSearchParams();
  const { t } = useTranslation();
  const filePath = searchParams.get('path');
  const baseDir = searchParams.get('baseDir') || undefined;
  const mode = searchParams.get('mode') === 'diff' ? 'diff' : 'file';
  const sessionId = searchParams.get('session') || undefined;

  if (!filePath) {
    return (
      <div className="flex h-screen items-center justify-center">
        <p className="text-sm text-muted-foreground">{t('preview.noFileSpecified')}</p>
      </div>
    );
  }

  return <PreviewStandalone filePath={filePath} baseDir={baseDir} mode={mode} sessionId={sessionId} />;
}

export default function PreviewPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-screen items-center justify-center">
          <SpinnerGap size={32} className="animate-spin text-muted-foreground" />
        </div>
      }
    >
      <PreviewContent />
    </Suspense>
  );
}
