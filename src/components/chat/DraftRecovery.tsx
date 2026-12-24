'use client';

import { useEffect, useState } from 'react';
import { usePromptInputAttachments } from '@/components/ai-elements/prompt-input';
import { useTranslation } from '@/hooks/useTranslation';
import { showToast } from '@/hooks/useToast';
import { readSecureSessionAttachment } from '@/lib/secure-attachment-url';
import type { EditableDraft, FileAttachment } from '@/types';

async function readDraftFile(sessionId: string, file: FileAttachment, signal: AbortSignal, workingDirectory?: string) {
  let data: Blob;
  if (file.filePath) {
    if (process.env.NEXT_PUBLIC_UNIFIED_PREVIEW === '1') {
      const result = await readSecureSessionAttachment(sessionId, file.filePath, () => !signal.aborted, undefined, signal);
      if (!result) return;
      data = result;
    } else {
      const params = new URLSearchParams({ path: file.filePath });
      if (workingDirectory) params.set('baseDir', workingDirectory);
      const response = await fetch('/api/files/raw?' + params, { signal });
      if (!response.ok) return;
      data = await response.blob();
    }
  } else {
    // Queue entries still carry their original base64 payload.
    if (!file.data && file.size) return;
    data = new Blob([Uint8Array.from(atob(file.data || ''), c => c.charCodeAt(0))]);
  }
  return new File([data], file.name, { type: file.type || data.type });
}

export function DraftRecovery({ draft, sessionId, workingDirectory, restore }: {
  draft?: EditableDraft;
  sessionId?: string;
  workingDirectory?: string;
  restore: (text: string) => void;
}) {
  const { add, openFileDialog } = usePromptInputAttachments();
  const { t } = useTranslation();
  const [received, setReceived] = useState<EditableDraft>();
  // Only consume after React commits the restored text and attachments.
  useEffect(() => {
    if (received && received === draft && received.sessionId === sessionId) received.accept();
  }, [received, draft, sessionId]);

  useEffect(() => {
    if (!draft || draft.sessionId !== sessionId || received === draft) return;
    const controller = new AbortController();
    const files = draft.files ?? [];
    void Promise.all(files.map(file => readDraftFile(sessionId, file, controller.signal, workingDirectory).catch(() => undefined)))
      .then(results => {
        if (controller.signal.aborted) return;
        restore(draft.content);
        results.forEach((file, index) => {
          if (file) add([file], files[index].filePath ?? files[index].sourcePath);
        });
        if (draft.skillName) showToast({ type: 'warning', message: t('agents.skills.reselect') });
        if (results.some(file => !file)) {
          showToast({ type: 'warning', message: t('messageInput.restoreFilesUnavailable'),
            action: { label: t('messageInput.restoreFilesSelect'), onClick: openFileDialog } });
        }
        setReceived(draft);
      });
    return () => controller.abort();
  }, [draft, received, sessionId, workingDirectory, restore, add, openFileDialog, t]);
  return null;
}
