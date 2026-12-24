'use client';

import { useEffect, useLayoutEffect, useState } from 'react';
import { usePromptInputAttachments } from '@/components/ai-elements/prompt-input';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';
import { showToast } from '@/hooks/useToast';
import { readStoredAttachment } from '@/lib/secure-attachment-url';
import type { EditableDraft, FileAttachment } from '@/types';

async function readDraftFile(sessionId: string, file: FileAttachment, signal: AbortSignal, workingDirectory?: string) {
  if (file.filePath) return readStoredAttachment(sessionId, file.filePath, file, workingDirectory, signal);
  // Queue entries still carry their original base64 payload.
  if (!file.data && file.size) return;
  const data = new Blob([Uint8Array.from(atob(file.data || ''), c => c.charCodeAt(0))]);
  return new File([data], file.name, { type: file.type || data.type });
}

export function DraftRecovery({ draft, sessionId, workingDirectory, restore, hasInput }: {
  draft?: EditableDraft;
  hasInput?: boolean;
  sessionId?: string;
  workingDirectory?: string;
  restore: (text: string) => void;
}) {
  const { add, openFileDialog, files: currentFiles } = usePromptInputAttachments();
  const { t } = useTranslation();
  const [received, setReceived] = useState<EditableDraft>();
  const occupied = !!hasInput || currentFiles.length > 0;
  // Only consume after React commits the restored text and attachments.
  useEffect(() => {
    if (received && received === draft && received.sessionId === sessionId) received.consume();
  }, [received, draft, sessionId]);

  // Cancel at commit, before a late read can write into another draft.
  useLayoutEffect(() => {
    if (!draft || draft.sessionId !== sessionId || received === draft || occupied) return;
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
  }, [draft, occupied, received, sessionId, workingDirectory, restore, add, openFileDialog, t]);
  if (!occupied || !draft || draft === received || draft.sessionId !== sessionId) return null;
  return (
    <div className="flex items-center gap-2 px-3 py-1 text-xs text-muted-foreground">
      {t('messageInput.draftWaiting')}
      <Button type="button" variant="link" size="xs" onClick={draft.consume}>{t('messageInput.discardWaitingDraft')}</Button>
    </div>
  );
}
