'use client';

import { useRef, useState, useEffect, useLayoutEffect, useCallback, type KeyboardEvent, type FormEvent } from 'react';
import type { ChatStatus } from 'ai';
import type { SendMessageFn, FileAttachment, Message, QueuedMessage, SessionStreamSnapshot } from '@/types';
import { useTranslation } from '@/hooks/useTranslation';
import { useContextUsage, type ContextUsageData } from '@/hooks/useContextUsage';
import { usePopoverState, type UsePopoverStateReturn } from '@/hooks/usePopoverState';
import { useRemoteAgents, type UseRemoteAgentsReturn } from '@/hooks/useRemoteAgents';
import { useProviderModels, type UseProviderModelsReturn } from '@/hooks/useProviderModels';
import { useCommandBadge, type UseCommandBadgeReturn } from '@/hooks/useCommandBadge';
import { showToast } from '@/hooks/useToast';
import { skillMenuUrl, verifySkillSelection, useSkillsPopover, type UseSkillsPopoverReturn } from '@/hooks/useSkillsPopover';
import { dataUrlToFileAttachment } from '@/lib/file-utils';
import { formatAttachmentMarker } from '@/lib/message-attachments';
import { resolveKeyAction, cycleIndex, buildBadgeAppend, shouldSteerOnSubmit } from '@/lib/message-input-logic';
import { useAutoSteerQueuePreferenceState } from '@/hooks/useAutoSteerQueuePreference';
import type { PromptInputSubmitMeta } from '@/components/ai-elements/prompt-input';
import { enqueueMessage } from '@/lib/message-queue';
import { triggerCompact } from '@/lib/compact-trigger';
import type { RollbackHandler } from '@/lib/undo-trigger';
import { isStreamActive } from '@/lib/stream-session-manager';
import { addPendingUserMessage, removeCachedMessage } from '@/lib/session-cache';

export interface UseMessageInputProps {
  onSend: SendMessageFn<void | Promise<boolean | void>>;
  onStop?: () => void;
  disabled?: boolean;
  focusOnSessionReady?: boolean;
  isStreaming?: boolean;
  sessionId?: string;
  queuedMessages?: QueuedMessage[];
  onCancelQueued?: (id: string) => void;
  onSteerQueued?: (id: string) => void;
  modelName?: string;
  modelSelectionId?: string;
  modelDisplayName?: string;
  onModelDisplayNameResolved?: (displayName: string) => void;
  onModelChange?: (model: string) => void;
  providerId?: string;
  onProviderModelChange?: (providerId: string, model: string, selectionId: string) => void;
  workingDirectory?: string;
  sdkInitMeta?: { tools?: unknown; slash_commands?: unknown; skills?: unknown } | null;
  prefill?: string;
  loadingDraft?: boolean;
  initialDraft?: string;
  onDraftClear?: () => void;
  onDraftSave?: (text: string) => void;
  effort?: string;
  onEffortChange?: (effort: string | undefined) => void;
  onEffortSupportChange?: (supported: boolean) => void;
  agentId?: string;
  onAgentChange?: (agentId: string | null) => void;
  messages?: Message[];
  streamSnapshot?: SessionStreamSnapshot | null;
  onLocalUserMessage?: (message: Message) => void;
  onRollback?: RollbackHandler;
}

export interface UseMessageInputReturn {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  inputValue: string;
  setInputValue: (value: string) => void;
  restoreDraft: (content: string) => void;
  showCompactConfirm: boolean;
  setShowCompactConfirm: (open: boolean) => void;
  executeCompact: () => void;
  handleSubmit: (msg: { text: string; files: Array<{ type: string; url: string; filename?: string; mediaType?: string; sourcePath?: string }> }, e: FormEvent<HTMLFormElement>, meta?: PromptInputSubmitMeta) => Promise<void | false>;
  handleKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  popover: UsePopoverStateReturn;
  skillsPopover: UseSkillsPopoverReturn;
  agents: UseRemoteAgentsReturn['agents'];
  resolveName: UseRemoteAgentsReturn['resolveName'];
  providerGroups: UseProviderModelsReturn['providerGroups'];
  currentProviderIdValue: UseProviderModelsReturn['currentProviderIdValue'];
  modelOptions: UseProviderModelsReturn['modelOptions'];
  currentModelOption: UseProviderModelsReturn['currentModelOption'];
  usage: ContextUsageData;
  cliBadge: UseCommandBadgeReturn['cliBadge'];
  setCliBadge: UseCommandBadgeReturn['setCliBadge'];
  removeCliBadge: UseCommandBadgeReturn['removeCliBadge'];
  currentModelValue: string;
  chatStatus: ChatStatus;
  showEffortSelector: boolean;
  selectedEffort: string;
  setSelectedEffort: (value: string) => void;
  supportedEfforts: string[] | undefined;
}

export function useMessageInput(props: UseMessageInputProps): UseMessageInputReturn {
  const {
    onSend,
    disabled,
    focusOnSessionReady = false,
    isStreaming,
    sessionId,
    onSteerQueued,
    modelName,
    modelSelectionId,
    onModelChange,
    providerId,
    onProviderModelChange,
    workingDirectory,
    sdkInitMeta,
    prefill,
    initialDraft,
    onDraftClear,
    onDraftSave,
    effort: effortProp,
    onEffortChange,
    onEffortSupportChange,
    agentId,
    messages,
    streamSnapshot,
    onLocalUserMessage,
    onRollback,
  } = props;

  const { t } = useTranslation();
  const autoSteerQueue = useAutoSteerQueuePreferenceState();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [inputValue, setInputValue] = useState(prefill || initialDraft || '');
  const [showCompactConfirm, setShowCompactConfirm] = useState(false);
  // ChatView keys this composer by session. Apply the saved text before any
  // child can observe an empty editor or an autosave can run.
  const [draftApplied, setDraftApplied] = useState(!props.loadingDraft);
  if (!draftApplied && !props.loadingDraft) {
    setDraftApplied(true);
    setInputValue(prefill || initialDraft || '');
  }
  const disabledRef = useRef(Boolean(disabled));

  useLayoutEffect(() => {
    disabledRef.current = Boolean(disabled);
    return () => { disabledRef.current = true; };
  }, [disabled]);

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

  // Only session pages request this. The new-chat composer shares this hook and
  // must not steal focus when agent configuration becomes ready.
  useEffect(() => {
    if (!focusOnSessionReady || !sessionId || disabled) return;
    const timer = setTimeout(() => {
      textareaRef.current?.focus();
    }, 50);
    return () => clearTimeout(timer);
  }, [sessionId, disabled, focusOnSessionReady]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.electronAPI?.shortcut?.onFocusInput) return;
    return window.electronAPI.shortcut.onFocusInput(() => {
      setTimeout(() => textareaRef.current?.focus(), 100);
    });
  }, []);

  useEffect(() => {
    if (draftApplied) onDraftSave?.(inputValue);
  }, [draftApplied, inputValue, onDraftSave]);

  const popover = usePopoverState();
  const { agents, resolveName } = useRemoteAgents();
  const {
    providerGroups,
    currentProviderIdValue,
    modelOptions,
    currentModelOption,
  } = useProviderModels(providerId, modelName, modelSelectionId);

  const usage = useContextUsage(
    messages ?? [],
    modelName ?? '',
    streamSnapshot,
    currentModelOption?.contextWindow,
  );

  useEffect(() => {
    if (modelName && modelOptions.length > 0 && !modelOptions.some(m => m.value === modelName)) {
      const fallback = modelOptions[0].value;
      onModelChange?.(fallback);
      onProviderModelChange?.(currentProviderIdValue, fallback, modelOptions[0].selectionId || fallback);
    }
  }, [modelName, modelOptions, currentProviderIdValue, onModelChange, onProviderModelChange]);

  const { cliBadge, setCliBadge, removeCliBadge } = useCommandBadge(textareaRef);

  const handleCompactTrigger = useCallback(() => {
    if (disabledRef.current || !sessionId) return;
    if (isStreamActive(sessionId)) return;
    setShowCompactConfirm(true);
  }, [sessionId]);

  const executeCompact = useCallback(async () => {
    if (disabledRef.current || !sessionId) return;
    if (isStreamActive(sessionId)) return;
    const displayMessage = `${t('compact.trigger' as Parameters<typeof t>[0])}(/compact)`;
    const clientMessageId = `compact-command:${crypto.randomUUID()}`;
    const userMessage: Message = {
      id: `temp-${clientMessageId}`,
      sdk_message_id: clientMessageId,
      session_id: sessionId,
      role: 'user',
      content: JSON.stringify([{ type: 'text' as const, text: displayMessage }]),
      created_at: new Date().toISOString(),
    };
    onLocalUserMessage?.(userMessage);
    addPendingUserMessage(userMessage);
    const started = await triggerCompact(sessionId, displayMessage, clientMessageId);
    if (!started) removeCachedMessage(sessionId, userMessage.id);
  }, [sessionId, t, onLocalUserMessage]);

  const handleUndoTrigger = useCallback(() => {
    if (disabledRef.current || !sessionId) return;
    const lastUser = messages
      ?.slice()
      .reverse()
      .find((m) => m.role === 'user' && m._rowid);
    if (!lastUser?.sources?.[0] || !onRollback) return;
    void onRollback(lastUser.sources[0]);
  }, [sessionId, messages, onRollback]);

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
    onUndoTrigger: handleUndoTrigger,
  });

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

  const restoreDraft = useCallback((content: string) => {
    setCliBadge(null);
    setInputValue(content);
    textareaRef.current?.focus();
  }, [setCliBadge]);

  const draftRef = useRef({ inputValue, cliBadge, sessionId });
  useLayoutEffect(() => { draftRef.current = { inputValue, cliBadge, sessionId }; }, [inputValue, cliBadge, sessionId]);

  const handleSubmit = useCallback(async (msg: { text: string; files: Array<{ type: string; url: string; filename?: string; mediaType?: string; sourcePath?: string }> }, e: FormEvent<HTMLFormElement>, submitMeta?: PromptInputSubmitMeta) => {
    e.preventDefault();
    const content = msg.text.trim();

    popover.closePopover();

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

    if ((!content && !hasFiles && !cliBadge) || disabledRef.current) return false;
    if (isStreaming && !sessionId) return false;

    if (cliBadge && !await verifySkillSelection(cliBadge, skillMenuUrl(agentId, sessionId, workingDirectory))) {
      showToast({ type: 'warning', message: t('agents.skills.reselect') });
      return false;
    }
    const badgeAppend = buildBadgeAppend(cliBadge);
    const skillName = cliBadge?.type === 'skill' ? cliBadge.name : undefined;
    const skill = skillName && cliBadge?.skillSourceId ? { skillName, skillSourceId: cliBadge.skillSourceId } : undefined;

    const blocks: Array<{ type: string; name?: string; text?: string }> = [];
    if (skillName) {
      blocks.push({ type: 'skill', name: skillName });
    }
    if (hasFiles && files.length > 0) {
      const fileMeta = files.map((f) => ({
        id: f.id,
        name: f.name,
        type: f.type,
        size: f.size,
        ...(f.type.startsWith('image/') && f.data ? { data: f.data } : {}),
      }));
      blocks.push({ type: 'text', text: formatAttachmentMarker(fileMeta) + (content || 'Please review the attached file(s).') });
    } else {
      blocks.push({ type: 'text', text: content || 'Please review the attached file(s).' });
    }

    const sendContent = content || 'Please review the attached file(s).';
    const sendFiles = hasFiles ? files : undefined;
    const blocksJson = JSON.stringify(blocks);

    if (isStreaming) {
      const id = enqueueMessage(sessionId!, {
        content: sendContent,
        files: sendFiles,
        badgeAppend,
        blocksJson,
        ...skill,
      });
      if (
        shouldSteerOnSubmit({
          isStreaming: true,
          autoSteerQueue: autoSteerQueue.loaded && autoSteerQueue.enabled,
          queueOnlyModifier: Boolean(submitMeta?.queueOnly),
        })
      ) {
        onSteerQueued?.(id);
      }
    } else {
      if (await onSend(sendContent, sendFiles, badgeAppend, blocksJson, skill) === false) return false;
    }

    const current = draftRef.current;
    if (current.sessionId !== sessionId) return;
    if (current.cliBadge === cliBadge) setCliBadge(null);
    if (current.inputValue === inputValue) {
      setInputValue('');
      onDraftClear?.();
    }
  }, [onSend, inputValue, isStreaming, sessionId, agentId, workingDirectory, t, popover, cliBadge, setCliBadge, onDraftClear, autoSteerQueue, onSteerQueued]);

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

  const supportedEfforts = currentModelOption?.efforts;
  const showEffortSelector = Boolean(supportedEfforts?.length);
  const [localEffort, setLocalEffort] = useState<string>('high');
  const selectedEffort = supportedEfforts?.includes(effortProp ?? localEffort)
    ? (effortProp ?? localEffort)
    : (supportedEfforts?.[0] ?? localEffort);
  const setSelectedEffort = useCallback((v: string) => {
    setLocalEffort(v);
    onEffortChange?.(v);
  }, [onEffortChange]);

  // Keep the saved value valid only when the selected model supports effort.
  // For an unsupported model, retain the session value so switching back to a
  // supporting model restores the user's previous choice.
  useEffect(() => {
    // Provider models load asynchronously. Until the selected model has been
    // resolved, preserve the session's saved effort instead of treating the
    // temporary absence of metadata as unsupported.
    if (!currentModelOption || !currentModelOption.efforts?.length) return;
    const modelEfforts = currentModelOption.efforts;
    const nextEffort = modelEfforts?.includes(effortProp ?? localEffort)
      ? (effortProp ?? localEffort)
      : modelEfforts?.[0];
    if (nextEffort !== effortProp) onEffortChange?.(nextEffort);
  }, [currentModelOption, effortProp, localEffort, onEffortChange]);

  useEffect(() => {
    onEffortSupportChange?.(Boolean(currentModelOption?.efforts?.length));
  }, [currentModelOption, onEffortSupportChange]);

  const currentModelValue = modelName || '';
  const chatStatus: ChatStatus = isStreaming ? 'streaming' : 'ready';

  return {
    textareaRef,
    searchInputRef,
    inputValue,
    setInputValue,
    restoreDraft,
    showCompactConfirm,
    setShowCompactConfirm,
    executeCompact,
    handleSubmit,
    handleKeyDown,
    popover,
    skillsPopover,
    agents,
    resolveName,
    providerGroups,
    currentProviderIdValue,
    modelOptions,
    currentModelOption,
    usage,
    cliBadge,
    setCliBadge,
    removeCliBadge,
    currentModelValue,
    chatStatus,
    showEffortSelector,
    selectedEffort,
    setSelectedEffort,
    supportedEfforts,
  };
}
