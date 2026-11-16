'use client';

import { useEffect, useState } from 'react';

export type SecurePreviewSource =
  | { status: 'idle' | 'loading' }
  | { status: 'ready'; file: Blob; version: string; editable: boolean; language: string }
  | { status: 'error' }
  | { status: 'unsupported' }
  | { status: 'changed' }
  | { status: 'too-large'; editable: boolean };

/** Read-only generated Markdown is copyable even though it is not editable. */
export function isPreviewTextReadable(source: SecurePreviewSource): source is Extract<SecurePreviewSource, { status: 'ready' }> {
  return source.status === 'ready' && (source.editable || source.language === 'markdown');
}

/** Fetch only the server-authorized session scope and ignore obsolete responses. */
export function useSecurePreviewSource(sessionId: string | undefined, filePath: string, enabled: boolean, revision = 0): SecurePreviewSource {
  const identity = JSON.stringify([sessionId, filePath, enabled, revision]);
  const [sequence, setSequence] = useState({ identity, value: 0 });
  const currentSequence = sequence.identity === identity ? sequence : { identity, value: sequence.value + 1 };
  if (sequence !== currentSequence) setSequence(currentSequence);
  const key = `${currentSequence.value}:${identity}`;
  const [state, setState] = useState<{ key: string; source: SecurePreviewSource }>({ key: '', source: { status: 'idle' } });
  useEffect(() => {
    if (!enabled || !sessionId || !filePath) {
      return;
    }
    const controller = new AbortController();
    let active = true;
    const query = new URLSearchParams({ session: sessionId, path: filePath });
    void fetch(`/api/files/secure-preview?${query}`, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!active) { await response.body?.cancel().catch(() => {}); return; }
        if (response.status === 409) {
          await response.body?.cancel().catch(() => {});
          if (active) setState({ key, source: { status: 'changed' } });
          return;
        }
        if (response.status === 422) {
          await response.body?.cancel().catch(() => {});
          if (active) setState({ key, source: { status: 'unsupported' } });
          return;
        }
        if (response.status === 413 || (response.ok && response.headers.get('x-preview-status') === 'too-large')) {
          await response.body?.cancel().catch(() => {});
          if (active) setState({ key, source: { status: 'too-large', editable: response.headers.get('x-file-editable') === '1' } });
          return;
        }
        const version = response.headers.get('x-file-version');
        const editable = response.headers.get('x-file-editable') === '1';
        const language = response.headers.get('x-file-language') || 'plaintext';
        if (!response.ok || !version || !/^[0-9a-f]{64}$/.test(version)) {
          await response.body?.cancel().catch(() => {});
          throw new Error('Preview unavailable');
        }
        const file = await response.blob();
        if (active) setState({ key, source: { status: 'ready', file, version, editable, language } });
      })
      .catch(() => { if (active) setState({ key, source: { status: 'error' } }); });
    return () => { active = false; controller.abort(); };
  }, [sessionId, filePath, enabled, key]);
  if (!enabled || !sessionId || !filePath) return { status: 'idle' };
  return state.key === key ? state.source : { status: 'loading' };
}
