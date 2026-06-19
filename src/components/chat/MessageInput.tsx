'use client';

import { useRef, useState, useCallback, useEffect, type KeyboardEvent, type FormEvent } from 'react';
import { Lightning } from "@/components/ui/icon";
import type { TranslationKey } from '@/i18n';
import { useTranslation } from '@/hooks/useTranslation';
import { useContextUsage } from '@/hooks/useContextUsage';

import {
  PromptInput,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputTools,
  PromptInputButton,
} from '@/components/ai-elements/prompt-input';
import type { ChatStatus } from 'ai';
import type { FileAttachment, Message, SessionStreamSnapshot } from '@/types';

import { SkillsPopover } from './SkillsPopover';
import { ModelSelectorDropdown } from './ModelSelectorDropdown';
import { AgentSelectorDropdown } from './AgentSelectorDropdown';
import { EffortSelectorDropdown } from './EffortSelectorDropdown';
import { PermissionSelectorDropdown } from './PermissionSelectorDropdown';
import { ContextUsageIndicator } from './ContextUsageIndicator';
import { FileAwareSubmitButton, AttachFileButton, FolderButton, FileTreeAttachmentBridge, RestoreFilesBridge, FileAttachmentsCapsules, SkillBadge, DirectoryCapsules } from './MessageInputParts';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { dataUrlToFileAttachment } from '@/lib/file-utils';
import { usePopoverState } from '@/hooks/usePopoverState';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { useProviderModels } from '@/hooks/useProviderModels';
import { useCommandBadge } from '@/hooks/useCommandBadge';
import { useSkillsPopover } from '@/hooks/useSkillsPopover';
import { resolveKeyAction, cycleIndex, buildBadgeAppend } from '@/lib/message-input-logic';
import { triggerCompact } from '@/lib/compact-trigger';
import { isStreamActive } from '@/lib/stream-session-manager';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

interface MessageInputProps {
  onSend: (content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string, skillName?: string) => void;
  onStop?: () => void;
  disabled?: boolean;
  isStreaming?: boolean;
  sessionId?: string;
  modelName?: string;
  onModelChange?: (model: string) => void;
  providerId?: string;
  onProviderModelChange?: (providerId: string, model: string) => void;
  workingDirectory?: string;
  onOpenFolder?: () => void;
  highlightFolder?: boolean;
  onFolderHighlightDismiss?: () => void;
  folderLocked?: boolean;
  /** Disable attach file button when workspace is bound */
  attachFileDisabled?: boolean;
  /** Effort selection lifted to parent for inclusion in the stream chain */
  effort?: string;
  onEffortChange?: (effort: string | undefined) => void;
  /** SDK init metadata — when available, used to validate command/skill availability */
  sdkInitMeta?: { tools?: unknown; slash_commands?: unknown; skills?: unknown } | null;
  /** Initial message pre-fill value (from URL param) */
  prefill?: string;
  /** Draft content restored from previous session */
  initialDraft?: string;
  /** Callback to clear draft after successful send */
  onDraftClear?: () => void;
  /** Callback to save draft when input changes */
  onDraftSave?: (text: string) => void;
  /** Permission profile for this session */
  permissionProfile?: 'default' | 'relaxed' | 'full_access';
  /** Callback when permission profile changes */
  onPermissionChange?: (profile: 'default' | 'relaxed' | 'full_access') => void;
  /** Agent ID for skill filtering */
  agentId?: string;
  onAgentChange?: (agentId: string | null) => void;
  /** Extra directories added to the session */
  extraDirectories?: string[];
  /** Callback when extra directories change */
  onExtraDirectoriesChange?: (dirs: string[]) => void;
  messages?: Message[];
  streamSnapshot?: SessionStreamSnapshot | null;
  /** Called when /compact triggers — inserts a local user message for immediate UI feedback */
  onLocalUserMessage?: (message: Message) => void;
}

export function MessageInput({
  onSend,
  onStop,
  disabled,
  isStreaming,
  sessionId,
  modelName,
  onModelChange,
  providerId,
  onProviderModelChange,
  workingDirectory,
  onOpenFolder,
  highlightFolder,
  folderLocked,
  attachFileDisabled,
  effort: effortProp,
  onEffortChange,
  sdkInitMeta,
  prefill,
  initialDraft,
  onDraftClear,
  onDraftSave,
  permissionProfile,
  onPermissionChange,
  agentId,
  onAgentChange,
  extraDirectories,
  onExtraDirectoriesChange,
  messages,
  streamSnapshot,
  onLocalUserMessage,
}: MessageInputProps) {
  const { t } = useTranslation();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [inputValue, setInputValue] = useState('');
  const [showCompactConfirm, setShowCompactConfirm] = useState(false);
  const draftAppliedRef = useRef(false);

  useEffect(() => {
    if (prefill) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- prefill is a one-time URL param, must apply on mount
      setInputValue(prefill);
      const url = new URL(window.location.href);
      url.searchParams.delete('prefill');
      window.history.replaceState({}, '', url.toString());
      setTimeout(() => textareaRef.current?.focus(), 100);
    }
  }, [prefill]);

  useEffect(() => {
    if (prefill) return;
    if (initialDraft && !draftAppliedRef.current) {
      draftAppliedRef.current = true;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- draft loads async from API, must apply when available
      setInputValue(initialDraft);
    }
  }, [initialDraft, prefill]);

  useEffect(() => {
    const timer = setTimeout(() => {
      textareaRef.current?.focus();
    }, 50);
    return () => clearTimeout(timer);
  }, [sessionId]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.electronAPI?.shortcut?.onFocusInput) return;
    return window.electronAPI.shortcut.onFocusInput(() => {
      setTimeout(() => textareaRef.current?.focus(), 100);
    });
  }, []);

  // Save draft on every input change (debounced inside useDraft)
  useEffect(() => {
    onDraftSave?.(inputValue);
  }, [inputValue, onDraftSave]);

  // --- Extracted hooks ---
  const popover = usePopoverState();
  const { agents, resolveName } = useRemoteAgents();
  const { providerGroups, currentProviderIdValue, modelOptions, currentModelOption, globalDefaultModel, globalDefaultProvider } = useProviderModels(providerId, modelName);

  const usage = useContextUsage(
    messages ?? [],
    modelName ?? '',
    streamSnapshot,
    currentModelOption?.contextWindow,
  );

  // Auto-correct model when it doesn't exist in the current provider's model list.
  // This prevents sending an unsupported model name (e.g. 'opus' to MiniMax which only has 'sonnet').
  // IMPORTANT: Only fall back to first model — never use globalDefaultModel here.
  // Global default model is only for NEW conversations (chat/page.tsx).
  // Existing sessions must keep their own selected model; if that model becomes
  // invalid (provider changed), fall back to the provider's first model, not the
  // global default, to avoid overwriting the session's model choice.
  useEffect(() => {
    if (modelName && modelOptions.length > 0 && !modelOptions.some(m => m.value === modelName)) {
      const fallback = modelOptions[0].value;
      onModelChange?.(fallback);
      onProviderModelChange?.(currentProviderIdValue, fallback);
    }
  }, [modelName, modelOptions, currentProviderIdValue, onModelChange, onProviderModelChange]);

  const { cliBadge, setCliBadge, removeCliBadge } = useCommandBadge(textareaRef);

  const handleCompactTrigger = useCallback(() => {
    if (!sessionId) return;
    if (isStreamActive(sessionId)) return;
    setShowCompactConfirm(true);
  }, [sessionId]);

  const executeCompact = useCallback(() => {
    if (!sessionId) return;
    const displayMessage = `${t('compact.trigger' as Parameters<typeof t>[0])}(/compact)`;
    onLocalUserMessage?.({
      id: 'temp-' + Date.now(),
      session_id: sessionId,
      role: 'user',
      content: JSON.stringify([{ type: 'text' as const, text: displayMessage }]),
      created_at: new Date().toISOString(),
    });
    triggerCompact(sessionId, displayMessage);
  }, [sessionId, t, onLocalUserMessage]);

  const skillsPopover = useSkillsPopover({
    sessionId,
    workingDirectory,
    sdkInitMeta,
    agentId,
    textareaRef,
    inputValue,
    setInputValue,
    popoverMode: popover.popoverMode,
    popoverFilter: popover.popoverFilter,
    triggerPos: popover.triggerPos,
    setPopoverMode: popover.setPopoverMode,
    setPopoverFilter: popover.setPopoverFilter,
    setPopoverItems: popover.setPopoverItems,
    setSelectedIndex: popover.setSelectedIndex,
    setTriggerPos: popover.setTriggerPos,
    closePopover: popover.closePopover,
    setCliBadge,
    onCompactTrigger: handleCompactTrigger,
  });



  // Listen for file tree "+" button: insert @filepath into textarea
  useEffect(() => {
    const handler = (e: Event) => {
      const filePath = (e as CustomEvent<{ path: string }>).detail?.path;
      if (!filePath) return;
      const mention = `@${filePath} `;
      setInputValue((prev) => {
        const needsSpace = prev.length > 0 && !prev.endsWith(' ') && !prev.endsWith('\n');
        return prev + (needsSpace ? ' ' : '') + mention;
      });
      setTimeout(() => textareaRef.current?.focus(), 0);
    };
    window.addEventListener('insert-file-mention', handler);
    return () => window.removeEventListener('insert-file-mention', handler);
  }, []);

  useEffect(() => {
    const handler = (e: Event) => {
      const prompt = (e as CustomEvent<string>).detail;
      if (prompt) {
        setInputValue(prompt);
        setTimeout(() => textareaRef.current?.focus(), 0);
      }
    };
    window.addEventListener('restore-input', handler);
    return () => window.removeEventListener('restore-input', handler);
  }, []);

  useEffect(() => {
    const handler = (e: Event) => {
      const name = (e as CustomEvent<string>).detail;
      if (name) {
        setCliBadge({ id: `skill-${name}`, name, type: 'skill' });
        setTimeout(() => textareaRef.current?.focus(), 0);
      }
    };
    window.addEventListener('restore-badge', handler);
    return () => window.removeEventListener('restore-badge', handler);
  }, [setCliBadge]);

  const handleSubmit = useCallback(async (msg: { text: string; files: Array<{ type: string; url: string; filename?: string; mediaType?: string; sourcePath?: string }> }, e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const content = msg.text.trim();

    popover.closePopover();

    // Convert PromptInput FileUIParts (with data URLs) to FileAttachment[]
    const convertFiles = async (): Promise<FileAttachment[]> => {
      if (!msg.files || msg.files.length === 0) return [];

      const attachments: FileAttachment[] = [];
      for (const file of msg.files) {
        if (!file.url) continue;
        try {
          const attachment = await dataUrlToFileAttachment(
            file.url,
            file.filename || 'file',
            file.mediaType || 'application/octet-stream',
            file.sourcePath,
          );
          attachments.push(attachment);
        } catch {
          // Skip files that fail conversion
        }
      }
      return attachments;
    };

    const files = await convertFiles();
    const hasFiles = files.length > 0;

    if ((!content && !hasFiles && !cliBadge) || disabled || isStreaming) return;

    // If CLI badge is active, inject userPromptAppend to guide model
    const badgeAppend = buildBadgeAppend(cliBadge);
    const skillName = cliBadge?.type === 'skill' ? cliBadge.name : undefined;
    if (cliBadge) setCliBadge(null);

    const blocks: Array<{ type: string; name?: string; text?: string }> = [];
    if (skillName) {
      blocks.push({ type: 'skill', name: skillName });
    }
    if (hasFiles && files.length > 0) {
      const fileMeta = files.map(f => ({
        id: f.id,
        name: f.name,
        type: f.type,
        size: f.size,
        ...(f.type.startsWith('image/') && f.data ? { data: f.data } : {}),
      }));
      blocks.push({ type: 'text', text: `<!--files:${JSON.stringify(fileMeta)}-->${content || 'Please review the attached file(s).'}` });
    } else {
      blocks.push({ type: 'text', text: content || 'Please review the attached file(s).' });
    }
    onSend(content || 'Please review the attached file(s).', hasFiles ? files : undefined, badgeAppend, JSON.stringify(blocks), skillName);
    setInputValue('');
    onDraftClear?.();
  }, [onSend, disabled, isStreaming, popover, cliBadge, setCliBadge, onDraftClear]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      const action = resolveKeyAction(e.key, {
        popoverMode: popover.popoverMode,
        popoverHasItems: popover.popoverItems.length > 0,
        inputValue,
        hasCliBadge: !!cliBadge,
      });

      switch (action.type) {
        case 'popover_navigate':
          e.preventDefault();
          popover.setSelectedIndex((prev) =>
            cycleIndex(prev, action.direction, popover.filteredItems.length),
          );
          return;

        case 'popover_select':
          e.preventDefault();
          if (popover.filteredItems[popover.selectedIndex]) {
            skillsPopover.insertItem(popover.filteredItems[popover.selectedIndex]);
          }
          return;

        case 'close_popover':
          e.preventDefault();
          popover.closePopover();
          return;

        case 'remove_cli_badge':
          e.preventDefault();
          removeCliBadge();
          return;

        case 'passthrough':
          break;
      }

    },
    [popover, skillsPopover, cliBadge, inputValue, removeCliBadge]
  );

  // Effort selector state — guard against undefined when model not found in current provider's list
  const currentModelMeta = currentModelOption as (typeof currentModelOption & { supportsEffort?: boolean; supportedEffortLevels?: string[] }) | undefined;
  const showEffortSelector = currentModelMeta?.supportsEffort === true;
  const [localEffort, setLocalEffort] = useState<string>('high');
  const selectedEffort = effortProp ?? localEffort;
  const setSelectedEffort = useCallback((v: string) => {
    setLocalEffort(v);
    onEffortChange?.(v);
  }, [onEffortChange]);

  const currentModelValue = modelName || '';
  const chatStatus: ChatStatus = isStreaming ? 'streaming' : 'ready';

  return (
    <div className="bg-background/80 backdrop-blur-lg px-8 pt-3 pb-3">
      <div className="mx-auto">
        <div className="relative">
          {/* Skills / File Popover */}
          <SkillsPopover
            popoverMode={popover.popoverMode}
            popoverRef={popover.popoverRef}
            filteredItems={popover.filteredItems}
            selectedIndex={popover.selectedIndex}
            popoverFilter={popover.popoverFilter}
            inputValue={inputValue}
            triggerPos={popover.triggerPos}
            searchInputRef={searchInputRef}
            onInsertItem={skillsPopover.insertItem}
            onSetSelectedIndex={popover.setSelectedIndex}
            onSetPopoverFilter={popover.setPopoverFilter}
            onSetInputValue={setInputValue}
            onClosePopover={popover.closePopover}
            onFocusTextarea={() => textareaRef.current?.focus()}
          />

          {/* PromptInput replaces the old input area */}
          <PromptInput
            onSubmit={handleSubmit}
            accept=""
            multiple
          >
            {/* Bridge: listens for file tree "+" button events */}
            <FileTreeAttachmentBridge />
            <RestoreFilesBridge />
            {/* Badge (Skill) */}
            {cliBadge && cliBadge.type === 'skill' && (
              <SkillBadge name={cliBadge.name} onRemove={removeCliBadge} />
            )}
            {/* File attachment capsules */}
            <FileAttachmentsCapsules />
            {/* Directory capsules */}
            <DirectoryCapsules
              workingDirectory={workingDirectory || ''}
              extraDirectories={extraDirectories || []}
              onRemove={(dir) => {
                const updated = (extraDirectories || []).filter(d => d !== dir);
                onExtraDirectoriesChange?.(updated);
              }}
              locked={!!sessionId}
            />
            <PromptInputTextarea
              ref={textareaRef}
              placeholder={t('chat.inputPlaceholder')}
              value={inputValue}
              onChange={(e) => skillsPopover.handleInputChange(e.currentTarget.value)}
              onKeyDown={handleKeyDown}
              disabled={disabled}
              className="min-h-12"
            />
            <PromptInputFooter>
              <PromptInputTools>
                {/* Attach file button */}
                <AttachFileButton disabled={attachFileDisabled} />

                {/* Folder button */}
                {onOpenFolder && (
                  <div className="relative flex flex-col items-center">
                    <FolderButton
                      onClick={onOpenFolder}
                      highlight={highlightFolder}
                      disabled={folderLocked}
                      disabledTooltip={folderLocked ? '工作空间已锁定' : undefined}
                    />
                    {highlightFolder && !folderLocked && (
                      <div
                        className="absolute top-full mt-1 flex flex-col items-center cursor-pointer z-10"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenFolder();
                        }}
                      >
                        <span className="block w-0 h-0 border-[5px] border-transparent border-b-foreground/90" />
                        <span className="rounded-md bg-foreground/90 px-2.5 py-1.5 text-[10px] text-background whitespace-nowrap shadow-md -mt-[1px]">
                          请选择项目目录以开始
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Slash command button */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <PromptInputButton onClick={skillsPopover.handleInsertSlash}>
                      <Lightning size={16} />
                    </PromptInputButton>
                  </TooltipTrigger>
                  <TooltipContent>
                    {t('composer.slashCommand' as TranslationKey)}
                  </TooltipContent>
                </Tooltip>

                <AgentSelectorDropdown
                  agents={agents}
                  currentAgentId={agentId ?? null}
                  onAgentChange={onAgentChange ?? (() => {})}
                  resolveName={resolveName}
                />

                {/* Model selector */}
                <ModelSelectorDropdown
                  currentModelValue={currentModelValue}
                  currentProviderIdValue={currentProviderIdValue}
                  providerGroups={providerGroups}
                  modelOptions={modelOptions}
                  onModelChange={onModelChange}
                  onProviderModelChange={onProviderModelChange}
                  globalDefaultModel={globalDefaultModel}
                  globalDefaultProvider={globalDefaultProvider}
                  currentUsedTokens={usage.used}
                />

                {/* Effort selector — only visible when model supports effort */}
                {showEffortSelector && (
                  <EffortSelectorDropdown
                    selectedEffort={selectedEffort}
                    onEffortChange={setSelectedEffort}
                    supportedEffortLevels={currentModelMeta?.supportedEffortLevels}
                  />
                )}

              </PromptInputTools>

              {/* Permission selector — placed next to submit button */}
              {permissionProfile && onPermissionChange && (
                <PermissionSelectorDropdown
                  sessionId={sessionId}
                  permissionProfile={permissionProfile}
                  onPermissionChange={onPermissionChange}
                />
              )}

              <div className="ml-auto flex items-center gap-1">
              {modelName && messages && (
                <ContextUsageIndicator
                  messages={messages}
                  modelName={modelName}
                  snapshot={streamSnapshot}
                  contextWindow={currentModelOption?.contextWindow}
                />
              )}
              <FileAwareSubmitButton
                status={chatStatus}
                onStop={onStop}
                disabled={disabled}
                inputValue={inputValue}
                hasBadge={!!cliBadge}
              />
            </div>
            </PromptInputFooter>
          </PromptInput>
        </div>
      </div>

      <AlertDialog open={showCompactConfirm} onOpenChange={setShowCompactConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('compact.confirmTitle' as Parameters<typeof t>[0])}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('compact.confirmDescription' as Parameters<typeof t>[0])}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={executeCompact}>
              {t('common.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
