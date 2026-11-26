'use client';

import { useEffect, useRef } from 'react';
import '@open-file-viewer/core/style.css';
import 'katex/dist/katex.min.css';
import styles from './OpenFileViewer.module.css';
import { PreviewViewerLifecycle } from '@/lib/preview-viewer-lifecycle';
import { validatePreviewSource } from '@/lib/preview-limits';
import { sanitizePreviewSvg } from '@/lib/preview-safe-svg';
import { resolveRelativePreviewAsset } from '@/lib/preview-relative-assets';

interface OpenFileViewerProps {
  /** Bytes already authorized and checked by the host; URLs are intentionally not accepted. */
  file: Blob;
  fileName: string;
  sessionId: string;
  filePath: string;
  mimeType?: string;
  locale: 'zh' | 'en';
  theme: 'light' | 'dark';
  /** Same-origin directory containing bundled PDF.js assets. */
  pdfAssetBase: string;
  onError: (error: Error) => void;
  onOpenFile?: (filePath: string) => void;
  onFallback?: () => void;
}

/** Shared renderer only. Callers must enforce authorization and format-specific safety first. */
export function OpenFileViewer({ file, fileName, sessionId, filePath, mimeType, locale, theme, pdfAssetBase, onError, onOpenFile, onFallback }: OpenFileViewerProps) {
  const container = useRef<HTMLDivElement>(null);
  const lifecycle = useRef(new PreviewViewerLifecycle());
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onFallbackRef = useRef(onFallback);
  onFallbackRef.current = onFallback;

  useEffect(() => {
    const current = lifecycle.current;
    const element = container.current;
    if (!element) return;
    let active = true;
    void current.replace(async (isCurrent) => {
      validatePreviewSource(file.size);
      const viewerFile = /\.svg$/i.test(fileName)
        ? new Blob([sanitizePreviewSvg(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))], { type: 'image/svg+xml' })
        : file;
      const [{ createViewer }, { createPreviewPlugins }] = await Promise.all([
        import('@open-file-viewer/core'),
        import('@/lib/preview-plugins'),
      ]);
      if (!isCurrent()) return null;
      return createViewer({
        container: element,
        file: viewerFile,
        fileName,
        mimeType,
        height: '100%',
        width: '100%',
        locale: locale === 'zh' ? 'zh-CN' : 'en-US',
        theme,
        plugins: createPreviewPlugins(fileName, pdfAssetBase, { sessionId, filePath }, () => { if (active && isCurrent()) onFallbackRef.current?.(); }),
        toolbar: false,
        onError: error => { if (active && isCurrent()) onErrorRef.current(error); },
      });
    }).catch(error => {
      if (active) onErrorRef.current(error instanceof Error ? error : new Error(String(error)));
    });
    return () => { active = false; current.destroy(); };
  }, [file, fileName, sessionId, filePath, mimeType, locale, theme, pdfAssetBase]);

  return <div ref={container} className={`h-full w-full ${styles.viewer}`} onClickCapture={event => {
    const target = event.target instanceof Element ? event.target.closest('a[data-preview-relative]') : null;
    if (!target || !container.current?.contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    const reference = target.getAttribute('data-preview-relative');
    const resolved = reference && resolveRelativePreviewAsset(filePath, reference);
    if (resolved) onOpenFile?.(resolved);
  }} />;
}
