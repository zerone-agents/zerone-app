import type { Locale } from '@/i18n';

export type SessionExportFormat = 'json' | 'markdown';

/** Use the server's UTF-8 attachment filename, never a filesystem path. */
export function sessionExportFilename(disposition: string | null, format: SessionExportFormat): string {
  const fallback = `conversation.${format === 'json' ? 'json' : 'md'}`;
  const encoded = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition?.match(/filename="([^"]+)"/i)?.[1];
  let name = plain;
  if (encoded) {
    try { name = decodeURIComponent(encoded); } catch { /* fall back to ASCII filename */ }
  }
  // Both desktop platforms reject these characters in filenames.
  const cleaned = name?.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').trim().replace(/[. ]+$/g, '');
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : fallback;
}

/** A cancellation can arrive after fetch resolves, while the body is read. */
export async function downloadSessionExport(options: {
  sessionId: string;
  format: SessionExportFormat;
  locale: Locale;
  signal: AbortSignal;
}): Promise<void> {
  const { sessionId, format, locale, signal } = options;
  signal.throwIfAborted();
  const query = new URLSearchParams({ format, locale });
  const response = await fetch(`/api/chat/sessions/${encodeURIComponent(sessionId)}/export?${query}`, {
    signal,
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Session export failed (${response.status})`);
  const blob = await response.blob();
  signal.throwIfAborted();
  const filename = sessionExportFilename(response.headers.get('Content-Disposition'), format);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // Keep the URL alive until the browser has started its download task.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
