'use client';

import { useEffect, useCallback } from 'react';
import { ArrowUp, Plus, X, Stop, Terminal, Lightning, FolderOpen, Lock } from '@/components/ui/icon';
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
  const enabled = isSubmitEnabled({
    inputValue,
    hasBadge,
    hasFiles,
    isStreaming,
    disabled: !!disabled,
  });

  return (
    <PromptInputSubmit
      status={status}
      onStop={onStop}
      disabled={!enabled}
      className="rounded-full"
    >
      {isStreaming ? (
        <Stop size={16} />
      ) : (
        <ArrowUp size={16} />
      )}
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
export function FolderButton({ onClick, highlight, disabled, disabledTooltip }: { onClick: () => void; highlight?: boolean; disabled?: boolean; disabledTooltip?: string }) {
  const { t } = useTranslation();

  const btn = (
    <PromptInputButton
      onClick={disabled ? undefined : onClick}
      tooltip={disabled ? undefined : t('chatList.addProjectFolder')}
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

  const handleAttach = useCallback(async (filePath: string, baseDir?: string) => {
    try {
      const params = new URLSearchParams({ path: filePath });
      if (baseDir) params.set('baseDir', baseDir);
      const res = await fetch(`/api/files/raw?${params}`);
      if (!res.ok) {
        window.dispatchEvent(new CustomEvent('insert-file-mention', { detail: { path: filePath } }));
        return;
      }
      const blob = await res.blob();
      const fileName = filePath.split('/').pop() || 'file';
      const contentType = res.headers.get('content-type') || 'application/octet-stream';
      const file = new File([blob], fileName, { type: contentType });
      attachments.add([file], filePath);
    } catch {
      window.dispatchEvent(new CustomEvent('insert-file-mention', { detail: { path: filePath } }));
    }
  }, [attachments]);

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

export function RestoreFilesBridge() {
  const attachments = usePromptInputAttachments();

  useEffect(() => {
    const handler = async (e: Event) => {
      const files = (e as CustomEvent<Array<{ id: string; name: string; type: string; size: number; filePath?: string }>>).detail;
      if (!files || files.length === 0) return;
      for (const f of files) {
        if (!f.filePath) continue;
        try {
          const params = new URLSearchParams({ path: f.filePath });
          const res = await fetch(`/api/files/raw?${params}`);
          if (!res.ok) continue;
          const blob = await res.blob();
          const file = new File([blob], f.name, { type: f.type || 'application/octet-stream' });
          attachments.add([file], f.filePath);
        } catch { }
      }
    };
    window.addEventListener('restore-files', handler);
    return () => window.removeEventListener('restore-files', handler);
  }, [attachments]);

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
 * CLI tool badge displayed above the textarea.
 */
export function CliBadge({
  name,
  onRemove,
}: {
  name: string;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex w-full items-center gap-1.5 px-3 pt-2.5 pb-0 order-first">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-status-success-muted text-status-success-foreground pl-2.5 pr-1.5 py-1 text-xs font-medium border border-status-success-border">
        <Terminal size={12} />
        <span>{t('badge.cli', { name })}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onRemove}
          className="ml-0.5 h-auto w-auto rounded-full p-0.5 hover:bg-status-success-border"
        >
          <X size={12} />
        </Button>
      </span>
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

export function DirectoryCapsules({
  workingDirectory,
  extraDirectories,
  onRemove,
  locked,
}: {
  workingDirectory: string;
  extraDirectories: string[];
  onRemove: (dir: string) => void;
  locked?: boolean;
}) {
  if (!workingDirectory && extraDirectories.length === 0) return null;
  if (locked) {
    if (extraDirectories.length === 0) return null;
    return (
      <div className="flex w-full flex-wrap items-center gap-1.5 px-3 pt-2 pb-0 order-first">
        {extraDirectories.map((dir) => (
          <span
            key={dir}
            className="inline-flex items-center gap-1.5 rounded-full bg-status-warning-muted text-status-warning-foreground pl-2 pr-1 py-0.5 text-xs font-medium border border-status-warning-border"
          >
            <FolderOpen size={12} />
            <span className="max-w-[200px] truncate text-[11px]" title={dir}>
              {dirLabel(dir)}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => onRemove(dir)}
              className="ml-0.5 h-auto w-auto rounded-full p-0.5 hover:bg-status-warning-border"
            >
              <X size={12} />
            </Button>
          </span>
        ))}
      </div>
    );
  }

  const dirLabel = (p: string) => {
    const parts = p.replace(/\\/g, '/').split('/');
    return parts[parts.length - 1] || p;
  };

  return (
    <div className="flex w-full flex-wrap items-center gap-1.5 px-3 pt-2 pb-0 order-first">
      {workingDirectory && (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-status-info-muted text-status-info-foreground pl-2 pr-2 py-0.5 text-xs font-medium border border-status-info-border">
          <FolderOpen size={12} />
          <span className="max-w-[200px] truncate text-[11px]" title={workingDirectory}>
            {dirLabel(workingDirectory)}
          </span>
          <Lock size={10} className="opacity-50" />
        </span>
      )}
      {extraDirectories.map((dir) => (
        <span
          key={dir}
          className="inline-flex items-center gap-1.5 rounded-full bg-status-warning-muted text-status-warning-foreground pl-2 pr-1 py-0.5 text-xs font-medium border border-status-warning-border"
        >
          <FolderOpen size={12} />
          <span className="max-w-[200px] truncate text-[11px]" title={dir}>
            {dirLabel(dir)}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => onRemove(dir)}
            className="ml-0.5 h-auto w-auto rounded-full p-0.5 hover:bg-status-warning-border"
          >
            <X size={12} />
          </Button>
        </span>
      ))}
    </div>
  );
}
