'use client';

import { Image } from 'antd';
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';

type MermaidApi = typeof import('mermaid')['default'];

let mermaidPromise: Promise<MermaidApi> | undefined;

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then(({ default: mermaid }) => {
      mermaid.initialize({
        flowchart: { htmlLabels: true, useMaxWidth: true },
        securityLevel: 'strict',
        startOnLoad: false,
        theme: 'default',
      });
      return mermaid;
    });
  }
  return mermaidPromise;
}

function makeSvgXmlSafe(svg: string): string {
  return svg.replace(
    /<(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)(\s[^>]*?)?\s*\/?>/gi,
    '<$1$2/>',
  );
}

export function OfficialMermaid({
  fallback,
  source,
}: {
  fallback: ReactNode;
  source: string;
}) {
  const reactId = useId();
  const [result, setResult] = useState<{
    failed?: boolean;
    source: string;
    svg?: string;
  }>({ source: '' });
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [previewOpen, setPreviewOpen] = useState(false);

  useEffect(() => {
    let active = true;

    const renderId = `zerone-mermaid-${reactId.replaceAll(':', '')}`;
    loadMermaid()
      .then((mermaid) => mermaid.render(renderId, source.trim()))
      .then(({ svg: renderedSvg }) => {
        if (active) setResult({ source, svg: renderedSvg });
      })
      .catch(() => {
        if (active) setResult({ failed: true, source });
      });

    return () => {
      active = false;
    };
  }, [reactId, source]);

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const renderedSvg = result.source === source ? result.svg ?? '' : '';
  const failed = result.source === source && result.failed;

  const openPreview = useCallback(() => {
    if (!renderedSvg) return;
    const nextUrl = URL.createObjectURL(
      new Blob([makeSvgXmlSafe(renderedSvg)], { type: 'image/svg+xml' }),
    );
    setPreviewUrl((previousUrl) => {
      if (previousUrl) URL.revokeObjectURL(previousUrl);
      return nextUrl;
    });
    setPreviewOpen(true);
  }, [renderedSvg]);

  if (failed) return fallback;
  if (!renderedSvg) return <div className="min-h-24 animate-pulse bg-muted/30" />;

  return (
    <>
      <div
        className="cursor-zoom-in overflow-hidden [&_svg]:block [&_svg]:h-auto [&_svg]:max-h-[480px] [&_svg]:w-full"
        dangerouslySetInnerHTML={{ __html: renderedSvg }}
        onClick={openPreview}
      />
      {previewUrl && (
        <Image
          alt=""
          preview={{
            onVisibleChange: setPreviewOpen,
            src: previewUrl,
            visible: previewOpen,
          }}
          src={previewUrl}
          style={{ display: 'none' }}
          wrapperStyle={{ display: 'none' }}
        />
      )}
    </>
  );
}
