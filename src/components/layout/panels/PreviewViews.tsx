'use client';

import Image from 'next/image';
import { Button } from '@/components/ui/button';
import { ArrowSquareOut, FolderOpen } from '@/components/ui/icon';
import { Light as SyntaxHighlighter } from 'react-syntax-highlighter';
import { Streamdown } from 'streamdown';
import { useTranslation } from '@/hooks/useTranslation';
import { useThemeFamily } from '@/lib/theme/context';
import { resolveCodeTheme, resolveHljsStyle } from '@/lib/theme/code-themes';
import { safeCode } from '@/lib/streamdown-code';
import { cjk } from '@streamdown/cjk';
import { createMathPlugin } from '@streamdown/math';
import { mermaid } from '@streamdown/mermaid';
import type { FilePreview as FilePreviewType } from '@/types';

const streamdownPlugins = { cjk, code: safeCode, math: createMathPlugin({ singleDollarTextMath: true }), mermaid };

type ViewMode = 'source' | 'rendered';

/** Extensions that support a rendered preview */
const RENDERABLE_EXTENSIONS = new Set(['.md', '.mdx', '.html', '.htm']);

function getExtension(filePath: string): string {
  const dot = filePath.lastIndexOf('.');
  return dot >= 0 ? filePath.slice(dot).toLowerCase() : '';
}

function isRenderable(filePath: string): boolean {
  return RENDERABLE_EXTENSIONS.has(getExtension(filePath));
}

function isHtml(filePath: string): boolean {
  const ext = getExtension(filePath);
  return ext === '.html' || ext === '.htm';
}

/** Capsule toggle for Source / Preview view mode */
export function ViewModeToggle({
  value,
  onChange,
}: {
  value: ViewMode;
  onChange: (v: ViewMode) => void;
}) {
  return (
    <div className="flex h-6 items-center rounded-full bg-muted p-0.5 text-[11px]">
      <Button
        variant="ghost"
        size="sm"
        className={`rounded-full px-2 py-0.5 font-medium h-auto ${value === 'source'
          ? 'bg-background text-foreground shadow-sm'
          : 'text-muted-foreground hover:text-foreground'
          }`}
        onClick={() => onChange('source')}
      >
        Source
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className={`rounded-full px-2 py-0.5 font-medium h-auto ${value === 'rendered'
          ? 'bg-background text-foreground shadow-sm'
          : 'text-muted-foreground hover:text-foreground'
          }`}
        onClick={() => onChange('rendered')}
      >
        Preview
      </Button>
    </div>
  );
}

/** Resolve hljs style from the current theme family + mode. */
function useDocCodeTheme(isDark: boolean) {
  const { family, families } = useThemeFamily();
  const codeTheme = resolveCodeTheme(families, family);
  return resolveHljsStyle(codeTheme, isDark);
}

/** Source code view using react-syntax-highlighter */
export function SourceView({ preview, isDark }: { preview: FilePreviewType; isDark: boolean }) {
  const hljsStyle = useDocCodeTheme(isDark);
  return (
    <div className="text-xs">
      <SyntaxHighlighter
        language={preview.language || 'plaintext'}
        style={hljsStyle}
        showLineNumbers
        customStyle={{
          margin: 0,
          padding: '8px',
          borderRadius: 0,
          fontSize: '11px',
          lineHeight: '1.5',
          background: 'transparent',
        }}
        lineNumberStyle={{
          minWidth: '2.5em',
          paddingRight: '8px',
          color: 'var(--muted-foreground)',
          opacity: 0.5,
          userSelect: 'none',
        }}
      >
        {preview.content || ''}
      </SyntaxHighlighter>
    </div>
  );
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
        srcDoc={content}
        sandbox=""
        className="h-full w-full border-0"
        title={t('docPreview.htmlPreview')}
      />
    );
  }

  // Markdown / MDX
  return (
    <div className="px-6 py-4 overflow-x-hidden break-words">
      <Streamdown
        className="size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_ul]:pl-6 [&_ol]:pl-6"
        plugins={streamdownPlugins}
      >
        {content}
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

export { isRenderable, isHtml, RENDERABLE_EXTENSIONS };
