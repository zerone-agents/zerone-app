'use client';

import { useEffect, useCallback, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { ArrowUp, Plus, X, Stop, Lightning, FolderOpen, Lock } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  PromptInputButton,
  PromptInputSubmit,
  usePromptInputAttachments,
} from '@/components/ai-elements/prompt-input';
import type { ChatStatus } from 'ai';
import { isSubmitEnabled } from '@/lib/message-input-logic';
import { usePanel } from '@/hooks/usePanel';
import { attachSecureFileOrMention, readSecureSessionAttachment } from '@/lib/secure-attachment-url';
import { showToast } from '@/hooks/useToast';
import type { FileAttachment } from '@/types';

export type RestorableInput = { text: string; files: FileAttachment[]; skillName: string | null };
export type RestoreInput = (input: RestorableInput) => void;
export interface InputRestoreHandle {
  canRestore: () => boolean;
  restore: (input: RestorableInput, signal?: AbortSignal) => Promise<boolean>;
}

const UNIFIED_PREVIEW = process.env.NEXT_PUBLIC_UNIFIED_PREVIEW === '1';

/**
 * Submit button that's aware of file attachments. Must be rendered inside PromptInput.
 */
export function FileAwareSubmitButton({
  status,
  onStop,
  disabled,
  inputValue,
  hasBadge,
}: {
  status: ChatStatus;
  onStop?: () => void;
  disabled?: boolean;
  inputValue: string;
  hasBadge: boolean;
}) {
  const attachments = usePromptInputAttachments();
  const hasFiles = attachments.files.length > 0;
  const isStreaming = status === 'streaming' || status === 'submitted';
  const hasContent = !!(inputValue.trim() || hasBadge || hasFiles);
  const enabled = isSubmitEnabled({
    inputValue,
    hasBadge,
    hasFiles,
    isStreaming,
    disabled: !!disabled,
  });

  // During active streaming with content, the button submits the form to enqueue.
  const isQueueMode = status === 'streaming' && hasContent;
  const buttonOnStop = isQueueMode ? undefined : onStop;

  return (
    <PromptInputSubmit
      status={status}
      onStop={buttonOnStop}
      disabled={!enabled}
      className="rounded-full"
    >
      {isStreaming && buttonOnStop ? <Stop size={16} /> : <ArrowUp size={16} />}
    </PromptInputSubmit>
  );
}

/**
 * Attachment button that opens the file dialog. Must be rendered inside PromptInput.
 */
export function AttachFileButton({ disabled, disabledTooltip }: { disabled?: boolean; disabledTooltip?: string }) {
  const attachments = usePromptInputAttachments();
  const { t } = useTranslation();

  const btn = (
    <PromptInputButton
      onClick={disabled ? undefined : () => attachments.openFileDialog()}
      tooltip={disabled ? undefined : t('messageInput.attachFiles')}
      className={cn(disabled && 'opacity-50 cursor-not-allowed')}
    >
      <Plus size={16} className={cn(disabled && 'pointer-events-none')} />
    </PromptInputButton>
  );

  if (disabled && disabledTooltip) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{btn}</TooltipTrigger>
        <TooltipContent>{disabledTooltip}</TooltipContent>
      </Tooltip>
    );
  }

  return btn;
}

/**
 * Folder button that opens folder picker dialog
 */
export function FolderButton({ onClick, highlight, disabled, disabledTooltip, showTooltip = true }: { onClick: () => void; highlight?: boolean; disabled?: boolean; disabledTooltip?: string; showTooltip?: boolean }) {
  const { t } = useTranslation();

  const btn = (
    <PromptInputButton
      onClick={disabled ? undefined : onClick}
      tooltip={disabled || !showTooltip ? undefined : t('chatList.addProjectFolder')}
      className={cn(
        disabled && 'opacity-50 cursor-not-allowed',
        highlight && 'ring-1 ring-destructive/60 bg-destructive/5',
      )}
    >
      <FolderOpen size={16} className={cn(highlight ? 'text-destructive' : undefined, disabled && 'pointer-events-none')} />
    </PromptInputButton>
  );

  if (disabled && disabledTooltip) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{btn}</TooltipTrigger>
        <TooltipContent>{disabledTooltip}</TooltipContent>
      </Tooltip>
    );
  }

  return btn;
}

/**
 * Bridge component that listens for 'attach-file-to-chat' custom events
 * from the file tree and adds the file as a proper attachment (capsule).
 * Uses /api/files/raw to fetch the real file binary, preserving type and content.
 */
export function FileTreeAttachmentBridge() {
  const attachments = usePromptInputAttachments();
  const { sessionId } = usePanel();
  const sessionGeneration = useRef(0);
  const sessionAbort = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const generation = sessionGeneration;
    generation.current++;
    const controller = new AbortController();
    sessionAbort.current = controller;
    return () => { controller.abort(); generation.current++; };
  }, [sessionId]);

  const handleAttach = useCallback(async (filePath: string, baseDir?: string) => {
    const generation = sessionGeneration.current;
    const isCurrent = () => sessionGeneration.current === generation;
    try {
      if (UNIFIED_PREVIEW) {
        await attachSecureFileOrMention(
          () => readSecureSessionAttachment(sessionId, filePath, isCurrent, undefined, sessionAbort.current?.signal),
          isCurrent,
          file => attachments.add([file], filePath),
          () => window.dispatchEvent(new CustomEvent('insert-file-mention', { detail: { path: filePath } })),
        );
        return;
      }
      const params = new URLSearchParams({ path: filePath });
      if (baseDir) params.set('baseDir', baseDir);
      const res = await fetch(`/api/files/raw?${params}`);
      if (!isCurrent()) return;
      if (!res.ok) {
        window.dispatchEvent(new CustomEvent('insert-file-mention', { detail: { path: filePath } }));
        return;
      }
      const blob = await res.blob();
      if (!isCurrent()) return;
      const fileName = filePath.split(/[\\/]/).pop() || 'file';
      const contentType = res.headers.get('content-type') || 'application/octet-stream';
      const file = new File([blob], fileName, { type: contentType });
      attachments.add([file], filePath);
    } catch {
      if (!isCurrent()) return;
      window.dispatchEvent(new CustomEvent('insert-file-mention', { detail: { path: filePath } }));
    }
  }, [attachments, sessionId]);

  useEffect(() => {
    const handler = (e: Event) => {
      const customEvent = e as CustomEvent<{ path: string; baseDir?: string }>;
      const filePath = customEvent.detail?.path;
      if (!filePath) return;
      handleAttach(filePath, customEvent.detail?.baseDir);
    };

    window.addEventListener('attach-file-to-chat', handler);
    return () => window.removeEventListener('attach-file-to-chat', handler);
  }, [handleAttach]);

  return null;
}

export function RestoreFilesBridge({ restoreInputRef, hasDraft, onRestore }: {
  restoreInputRef?: React.Ref<InputRestoreHandle>;
  hasDraft: boolean;
  onRestore: RestoreInput;
}) {
  const attachments = usePromptInputAttachments();
  const { sessionId } = usePanel();
  const { t } = useTranslation();
  const sessionAbort = useRef<AbortController | null>(null);
  const restoring = useRef(false);
  const draftVersion = useRef(0);
  useLayoutEffect(() => { draftVersion.current++; }, [hasDraft, attachments.files.length]);
  useLayoutEffect(() => {
    const controller = new AbortController();
    sessionAbort.current = controller;
    return () => controller.abort();
  }, [sessionId]);

  const restoreFiles = useCallback(async (input: RestorableInput, discardSignal?: AbortSignal) => {
    const { files } = input;
    const sessionSignal = sessionAbort.current?.signal;
    if (!sessionSignal) return false;
    // Navigation cancels only this read; explicit discard cancels the pending draft too.
    const signal = discardSignal ? AbortSignal.any([sessionSignal, discardSignal]) : sessionSignal;
    const isCurrent = () => !signal.aborted;
    const version = draftVersion.current;
    const loaded: { file: File; path: string }[] = [];
    for (const { filePath, name, type } of files) {
      if (!isCurrent()) return false;
      if (!filePath) continue;
      try {
        let blob: Blob | undefined;
        if (UNIFIED_PREVIEW) {
          blob = await readSecureSessionAttachment(sessionId, filePath, isCurrent, undefined, signal);
        } else {
          const res = await fetch(`/api/files/raw?${new URLSearchParams({ path: filePath })}`, { signal });
          if (res.ok) blob = await res.blob();
        }
        if (blob) loaded.push({ file: new File([blob], name, { type: type || blob.type || 'application/octet-stream' }), path: filePath });
      } catch { /* Report missing files together below. */ }
    }
    if (!isCurrent()) return false;
    // Apply the whole draft at once. A late attachment read must not change
    // another draft or allow Enter to send the text without its attachments.
    if (version !== draftVersion.current) {
      showToast({ type: 'info', message: t('message.restoreDraftConflict') });
      return false;
    }
    onRestore(input);
    for (const { file, path } of loaded) attachments.add([file], path);
    if (loaded.length < files.length) {
      showToast({
        type: 'warning', message: t('messageInput.restoreFilesUnavailable'),
        action: { label: t('messageInput.restoreFilesSelect'), onClick: () => { if (isCurrent()) attachments.openFileDialog(); } },
      });
    }
    return true;
  }, [attachments, sessionId, t, onRestore]);

  useImperativeHandle(restoreInputRef, () => {
    const canRestore = () => {
      if (restoring.current) return false;
      if (!hasDraft && !attachments.files.length) return true;
      showToast({ type: 'info', message: t('message.restoreDraftConflict') });
      return false;
    };
    return {
      canRestore,
      async restore(input, signal) {
        if (!canRestore()) return false;
        restoring.current = true;
        try { return await restoreFiles(input, signal); }
        finally { restoring.current = false; }
      },
    };
  }, [hasDraft, attachments.files.length, restoreFiles, t]);

  return null;
}

/**
 * Capsule display for attached files, rendered inside PromptInput context.
 */
export function FileAttachmentsCapsules() {
  const attachments = usePromptInputAttachments();

  if (attachments.files.length === 0) return null;

  return (
    <div className="flex w-full flex-wrap items-center gap-1.5 px-3 pt-2 pb-0 order-first">
      {attachments.files.map((file) => {
        const isImage = file.mediaType?.startsWith('image/');
        return (
          <span
            key={file.id}
            className="inline-flex items-center gap-1.5 rounded-full bg-status-success-muted text-status-success-foreground pl-2 pr-1 py-0.5 text-xs font-medium border border-status-success-border"
          >
            {isImage && file.url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={file.url}
                alt={file.filename || 'image'}
                className="h-5 w-5 rounded object-cover"
              />
            )}
            <span className="max-w-[120px] truncate text-[11px]">
              {file.filename || 'file'}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => attachments.remove(file.id)}
              className="ml-0.5 h-auto w-auto rounded-full p-0.5 hover:bg-status-success-border"
            >
              <X size={12} />
            </Button>
          </span>
        );
      })}
    </div>
  );
}


/**
 * Skill badge displayed above the textarea.
 */
export function SkillBadge({
  name,
  onRemove,
}: {
  name: string;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex w-full items-center gap-1.5 px-3 pt-2.5 pb-0 order-first">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-status-info-muted text-status-info-foreground pl-2.5 pr-1.5 py-1 text-xs font-medium border border-status-info-border">
        <Lightning size={12} />
        <span>{t('badge.skill', { name })}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onRemove}
          className="ml-0.5 h-auto w-auto rounded-full p-0.5 hover:bg-status-info-border"
        >
          <X size={12} />
        </Button>
      </span>
    </div>
  );
}

export function SkillCard({ name }: { name: string }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-status-info-muted text-status-info-foreground pl-2.5 pr-2.5 py-1 text-xs font-medium border border-status-info-border mb-1.5">
      <Lightning size={12} />
      <span>{t('badge.skill', { name })}</span>
    </span>
  );
}

/** Displays the project directory bound to a new chat before its first message. */
export function DirectoryCapsule({ workingDirectory }: { workingDirectory: string }) {
  if (!workingDirectory) return null;

  const label = workingDirectory.replace(/\\/g, '/').split('/').filter(Boolean).pop() || workingDirectory;

  return (
    <div className="flex w-full flex-wrap items-center gap-1.5 px-3 pt-2 pb-0 order-first">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-status-info-muted text-status-info-foreground pl-2 pr-2 py-0.5 text-xs font-medium border border-status-info-border">
        <FolderOpen size={12} />
        <span className="max-w-[200px] truncate text-[11px]" title={workingDirectory}>
          {label}
        </span>
        <Lock size={10} className="opacity-50" />
      </span>
    </div>
  );
}
