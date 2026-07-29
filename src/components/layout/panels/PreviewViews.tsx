'use client';

import Image from 'next/image';
import { Children, isValidElement } from 'react';
import type { HTMLAttributes, ImgHTMLAttributes, ReactNode } from 'react';
import { Image as LobeImage } from '@lobehub/ui';
import { Button } from '@/components/ui/button';
import { ArrowSquareOut, FolderOpen } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { MarkdownContent } from '@/components/ui/markdown-content';
import { SafeLink, resolveRelativeImagePaths } from '@/lib/markdown-helpers';
import type { FilePreview as FilePreviewType } from '@/types';


/** Extensions that support a rendered preview */
const RENDERABLE_EXTENSIONS = new Set(['.md', '.mdx', '.html', '.htm']);

type MarkdownParagraphProps = HTMLAttributes<HTMLParagraphElement> & {
  children?: ReactNode;
  node?: unknown;
};

type MarkdownImageProps = ImgHTMLAttributes<HTMLImageElement> & {
  node?: unknown;
};

function MarkdownPreviewImage({ alt, node, src, ...props }: MarkdownImageProps) {
  void node;
  if (typeof src !== 'string') return null;

  if (src.startsWith('https://img.shields.io/')) {
    // eslint-disable-next-line @next/next/no-img-element -- Shields.io assets are externally rendered badges.
    return <img {...props} src={src} alt={alt ?? ''} className="inline-block align-middle" />;
  }

  return <LobeImage src={src} alt={alt} objectFit="contain" variant="borderless" loading="eager" />;
}

function containsImage(children: ReactNode): boolean {
  return Children.toArray(children).some((child) => {
    if (!isValidElement<{ children?: ReactNode; src?: unknown }>(child)) return false;
    return typeof child.props.src === 'string' || containsImage(child.props.children);
  });
}

function MarkdownPreviewParagraph({ children, node, ...props }: MarkdownParagraphProps) {
  void node;
  // Lobe's Image component has a block-level root. Replace only paragraphs
  // containing an image, including images nested in a link, with a block container.
  if (containsImage(children)) return <div {...props}>{children}</div>;
  return <p {...props}>{children}</p>;
}

function getExtension(filePath: string): string {
  const dot = filePath.lastIndexOf('.');
  return dot >= 0 ? filePath.slice(dot).toLowerCase() : '';
}

export function isRenderable(filePath: string): boolean {
  return RENDERABLE_EXTENSIONS.has(getExtension(filePath));
}

function isHtml(filePath: string): boolean {
  const ext = getExtension(filePath);
  return ext === '.html' || ext === '.htm';
}

/** Rendered view for markdown / HTML files */
export function RenderedView({
  content,
  filePath,
  baseDir,
}: {
  content: string;
  filePath: string;
  baseDir?: string;
}) {
  const { t } = useTranslation();
  if (isHtml(filePath)) {
    return (
      <iframe
        srcDoc={content}
        sandbox=""
        className="h-full w-full border-0"
        title={t('docPreview.htmlPreview')}
      />
    );
  }

  const dir = filePath.includes('/') ? filePath.substring(0, filePath.lastIndexOf('/')) : '';
  const resolved = dir ? resolveRelativeImagePaths(content, dir, baseDir) : content;

  return (
    <div className="px-4 py-2 overflow-x-hidden break-words text-sm max-w-full [&_img]:max-w-full [&_img]:h-auto [&_table]:max-w-full [&_table]:overflow-x-auto [&_pre]:max-w-full [&_video]:max-w-full [&_video]:h-auto">
      <MarkdownContent variant="full"
        components={{
          a: SafeLink,
          img: MarkdownPreviewImage,
          p: MarkdownPreviewParagraph,
        }}
      >
        {resolved}
      </MarkdownContent>
    </div>
  );
}

/** Image view for image files */
export function ImageView({ preview }: { preview: FilePreviewType }) {
  if (preview.type !== 'image' || !preview.data || !preview.mimeType) {
    return null;
  }
  const src = `data:${preview.mimeType};base64,${preview.data}`;
  return (
    <div className="flex h-full items-center justify-center p-4 relative max-h-full max-w-full">
      <Image
        src={src}
        alt={preview.path.split('/').pop() || 'image'}
        className="max-h-full max-w-full object-contain"
        fill
        sizes="(max-width: 800px) 100vw, 800px"
      />
    </div>
  );
}

/** PDF view using object/embed */
export function PdfView({ preview }: { preview: FilePreviewType }) {
  if (preview.type !== 'pdf' || !preview.data) {
    return null;
  }
  const src = `data:application/pdf;base64,${preview.data}`;
  return (
    <div className="h-full w-full">
      <object
        data={src}
        type="application/pdf"
        className="h-full w-full"
      >
        <embed src={src} type="application/pdf" className="h-full w-full" />
      </object>
    </div>
  );
}

/** DOCX view using iframe with converted HTML */
export function DocxView({ preview }: { preview: FilePreviewType }) {
  const { t } = useTranslation();
  if (preview.type !== 'docx' || !preview.content) {
    return null;
  }
  return (
    <div className="h-full w-full p-3">
      <iframe
        srcDoc={preview.content}
        sandbox=""
        className="h-full w-full border-0"
        title={t('docPreview.docxPreview')}
      />
    </div>
  );
}

/** Unsupported file type view */
export function UnsupportedView({ preview }: { preview: FilePreviewType }) {
  const { t } = useTranslation();

  const handleOpenInDefault = () => {
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(preview.path);
    } else {
      fetch('/api/files/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: preview.path }),
      }).catch(() => { });
    }
  };

  const handleOpenFolder = () => {
    const folderPath = preview.path.substring(0, preview.path.lastIndexOf('/'));
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(folderPath || preview.path);
    } else {
      fetch('/api/files/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: folderPath || preview.path }),
      }).catch(() => { });
    }
  };

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <p className="text-sm text-muted-foreground">{t('preview.unsupported')}</p>
      <div className="flex flex-col gap-2">
        <Button variant="outline" size="sm" onClick={handleOpenInDefault} className="justify-start w-full">
          <ArrowSquareOut size={14} className="mr-1.5" />
          {t('preview.openInDefault')}
        </Button>
        <Button variant="outline" size="sm" onClick={handleOpenFolder} className="justify-start w-full">
          <FolderOpen size={14} className="mr-1.5" />
          {t('preview.openFolder')}
        </Button>
      </div>
    </div>
  );
}

export { isHtml, RENDERABLE_EXTENSIONS };
