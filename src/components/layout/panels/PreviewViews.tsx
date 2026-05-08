'use client';

import Image from 'next/image';
import { Button } from '@/components/ui/button';
import { ArrowSquareOut, FolderOpen } from '@/components/ui/icon';
import { Streamdown } from 'streamdown';
import { useTranslation } from '@/hooks/useTranslation';
import { extractFrontmatter, FrontmatterTable } from '@/lib/frontmatter-render';
import { safeRehypePlugins, SafeLink, NoDownloadImg } from '@/lib/streamdown-helpers';
import { safeCode } from '@/lib/streamdown-code';
import { cjk } from '@streamdown/cjk';
import { createMathPlugin } from '@streamdown/math';
import { mermaid } from '@streamdown/mermaid';
import type { FilePreview as FilePreviewType } from '@/types';

const streamdownPlugins = { cjk, code: safeCode, math: createMathPlugin({ singleDollarTextMath: true }), mermaid };

/** Extensions that support a rendered preview */
const RENDERABLE_EXTENSIONS = new Set(['.md', '.mdx', '.html', '.htm']);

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

function wrapHtmlForPreview(html: string): string {
  const responsiveMeta = '<meta name="viewport" content="width=device-width, initial-scale=1.0">';
  const baseStyle = `<style>body{margin:0;overflow-x:hidden}img,video,table,iframe{max-width:100%;height:auto}pre{overflow-x:auto;white-space:pre-wrap;word-break:break-word}</style>`;

  if (html.includes('<head>')) {
    return html.replace('<head>', `<head>${responsiveMeta}${baseStyle}`);
  }
  if (html.includes('<html>')) {
    return html.replace('<html>', `<html><head>${responsiveMeta}${baseStyle}</head>`);
  }
  return `<!DOCTYPE html><html><head>${responsiveMeta}${baseStyle}</head><body>${html}</body></html>`;
}

/** Rendered view for markdown / HTML files */
export function RenderedView({
  content,
  filePath,
}: {
  content: string;
  filePath: string;
}) {
  const { t } = useTranslation();
  if (isHtml(filePath)) {
    return (
      <iframe
        srcDoc={wrapHtmlForPreview(content)}
        sandbox=""
        className="h-full w-full border-0"
        title={t('docPreview.htmlPreview')}
      />
    );
  }

  // Markdown / MDX
  const frontmatter = extractFrontmatter(content);

  return (
    <div className="px-4 py-2 overflow-x-hidden break-words text-sm max-w-full [&_img]:max-w-full [&_img]:h-auto [&_table]:max-w-full [&_table]:overflow-x-auto [&_pre]:max-w-full [&_video]:max-w-full [&_video]:h-auto">
      {frontmatter && <FrontmatterTable pairs={frontmatter.pairs} />}
      <Streamdown
        className="size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_ul]:pl-3 [&_ol]:pl-3"
        plugins={streamdownPlugins}
        rehypePlugins={[...safeRehypePlugins]}
        components={{
          p: ({ children, ...props }) => (
            <div className="mb-4" {...props}>
              {children}
            </div>
          ),
          a: SafeLink,
          img: NoDownloadImg,
        }}
      >
        {frontmatter ? frontmatter.body : content}
      </Streamdown>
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
    <div className="h-full w-full">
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
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={handleOpenInDefault}>
          <ArrowSquareOut size={14} className="mr-1.5" />
          {t('preview.openInDefault')}
        </Button>
        <Button variant="outline" size="sm" onClick={handleOpenFolder}>
          <FolderOpen size={14} className="mr-1.5" />
          {t('preview.openFolder')}
        </Button>
      </div>
    </div>
  );
}

export { isHtml, RENDERABLE_EXTENSIONS };
