'use client';

import { useEffect, useState } from 'react';
import { OpenFileViewer } from './OpenFileViewer';
import { isPreviewTextReadable, useSecurePreviewSource } from '@/hooks/useSecurePreviewSource';
import { useTranslation } from '@/hooks/useTranslation';
import { useTheme } from '@/components/layout/ThemeProvider';
import { Button } from '@/components/ui/button';
import { SpinnerGap } from '@/components/ui/icon';
import { requiresOfflineFallback } from '@/lib/preview-format-policy';

interface SecureFilePreviewProps {
  sessionId?: string;
  filePath: string;
  revision?: number;
  onOpenInDefault: () => void;
  onOpenInFileManager: () => void;
  onEditableChange?: (editable: boolean) => void;
  onTextChange?: (text: string | undefined) => void;
  onLanguageChange?: (language: string | undefined) => void;
  onOpenFile?: (filePath: string) => void;
}

/** Shared session-scoped source and viewer for both preview surfaces. */
export function SecureFilePreview(props: SecureFilePreviewProps) {
  const key = JSON.stringify([props.sessionId, props.filePath, props.revision]);
  return <SecureFilePreviewInner key={key} {...props} />;
}

function SecureFilePreviewInner({ sessionId, filePath, revision = 0, onOpenInDefault, onOpenInFileManager, onEditableChange, onTextChange, onLanguageChange, onOpenFile }: SecureFilePreviewProps) {
  const { locale, t } = useTranslation();
  const { resolvedTheme } = useTheme();
  const [retry, setRetry] = useState(0);
  const name = filePath.split(/[\\/]/).pop() || '';
  const offlineUnavailable = name.includes('.') && requiresOfflineFallback(name.split('.').pop() || '', '');
  const source = useSecurePreviewSource(sessionId, filePath, !offlineUnavailable, revision + retry);
  const editable = (source.status === 'ready' || source.status === 'too-large') && source.editable;
  useEffect(() => { onEditableChange?.(editable); }, [editable, onEditableChange]);
  const language = source.status === 'ready' && source.editable ? source.language : undefined;
  useEffect(() => { onLanguageChange?.(language); }, [language, onLanguageChange]);
  useEffect(() => {
    if (!onTextChange) return;
    if (!isPreviewTextReadable(source)) { onTextChange(undefined); return; }
    let active = true;
    void source.file.arrayBuffer().then(bytes => {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      if (active) onTextChange(text);
    }).catch(() => { if (active) onTextChange(undefined); });
    return () => { active = false; };
  }, [source, onTextChange]);
  const [renderFailed, setRenderFailed] = useState(false);
  const [fallback, setFallback] = useState(false);
  const unavailable = !sessionId || source.status === 'error' || renderFailed;
  const tooLarge = source.status === 'too-large';
  const unsupported = source.status === 'unsupported';
  const changed = source.status === 'changed';
  if (unavailable || tooLarge || offlineUnavailable || unsupported || changed || fallback) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-sm text-muted-foreground">{t(tooLarge ? 'preview.secureSourceTooLarge' : changed ? 'preview.sourceChanged' : unsupported ? 'preview.unsafeFormatUnavailable' : offlineUnavailable ? 'preview.offlineFormatUnavailable' : fallback ? 'preview.unsupported' : 'preview.secureSourceUnavailable')}</p>
        {(changed || (unavailable && !!sessionId)) && <Button variant="outline" size="sm" onClick={() => {
          onEditableChange?.(false);
          onTextChange?.(undefined);
          onLanguageChange?.(undefined);
          setRenderFailed(false);
          setRetry(value => value + 1);
        }}>{t('error.retry')}</Button>}
        <Button variant="outline" size="sm" onClick={onOpenInDefault}>{t('preview.openInDefault')}</Button>
        <Button variant="outline" size="sm" onClick={onOpenInFileManager}>{t('preview.openFolder')}</Button>
      </div>
    );
  }
  if (source.status !== 'ready') {
    return <div className="flex items-center justify-center py-12"><SpinnerGap size={20} className="animate-spin text-muted-foreground" /></div>;
  }
  return (
    <OpenFileViewer
      file={source.file}
      fileName={filePath.split(/[\\/]/).pop() || filePath}
      sessionId={sessionId!}
      filePath={filePath}
      locale={locale}
      theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
      pdfAssetBase="/vendor/pdfjs/"
      onOpenFile={onOpenFile}
      onError={() => setRenderFailed(true)}
      onFallback={() => setFallback(true)}
    />
  );
}
