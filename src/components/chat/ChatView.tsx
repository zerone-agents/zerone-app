'use client';

import { useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { useAppRouter } from '@/hooks/useAppRouter';
import { Button } from '@/components/ui/button';
import { motion, useReducedMotion } from 'motion/react';
import type { Message, MessagesResponse, SessionStreamSnapshot } from '@/types';
import { MessageList } from './MessageList';
import { MessageInput } from './MessageInput';
import type { RestoreInput } from './MessageInputParts';
import { pendingRollback, triggerUndo, type RollbackHandler } from '@/lib/undo-trigger';
import { useRollbackInput } from '@/hooks/useRollbackInput';
import { FolderPicker } from './FolderPicker';
import { PermissionPrompt } from './PermissionPrompt';
import { UserQuestionPanel } from './UserQuestionPanel';
import { usePanel } from '@/hooks/usePanel';
import { useNativeFolderPicker } from '@/hooks/useNativeFolderPicker';
import { useTranslation } from '@/hooks/useTranslation';
import { loadLastGenerated } from '@/lib/image-ref-store';
import { useStreamSubscription } from '@/hooks/useStreamSubscription';
import { useAutoSendMessage } from '@/hooks/useAutoSendMessage';
import { useChatSideEffects } from '@/hooks/useChatSideEffects';
import { useDraft } from '@/hooks/useDraft';
import { useChatQuestions } from '@/hooks/useChatQuestions';
import { useChatSendMessage } from '@/hooks/useChatSendMessage';
import { useRuntimeWebSocketConnection } from '@/hooks/useRuntimeWebSocketConnection';
import { useMessageQueue } from '@/hooks/useMessageQueue';
import { useMessageQueueDrain } from '@/hooks/useMessageQueueDrain';
import {
  stopStream,
  getSnapshot,
  isStreamActive,
  clearStreamAfterRollback,
  respondToPermission,
} from '@/lib/stream-session-manager';
import { clearPendingUserMessages, invalidateSessionCache, updateCachedSessionModelDisplayName } from '@/lib/session-cache';
import { mergeSessionHistory } from '@/lib/live-stream/reconcile-cache';
import { shouldShowWebSocketReconnecting } from '@/lib/runtime-websocket-status';
import { persistSessionAgent } from '@/lib/session-agent-client';
import { MESSAGE_PAGE_SIZE } from '@/lib/constants';
import { SearchFindBar } from '@/components/search/SearchFindBar';
import { useSessionSearchStateBroadcast } from '@/hooks/useSessionSearchStateBroadcast';
import { useLastConversationConfig } from '@/hooks/useLastConversationConfig';
import { SessionTodoCapsule } from './SessionTodoCapsule';
import { ChatInterruptionBanner } from './ChatInterruptionBanner';
import type { ChatInterruptionState } from '@/lib/chat-interruption';

interface InSessionMatch { messageId: string; rowid: number }

interface ChatViewProps {
  sessionId: string;
  initialMessages?: Message[];
  messagesVersion?: number;
  initialHasMore?: boolean;
  initialNextCursor?: string;
  modelName?: string;
  modelSelectionId?: string;
  modelDisplayName?: string;
  initialEffort?: string;
  providerId?: string;
  initialPermissionProfile?: 'default' | 'relaxed' | 'full_access';
  agentId?: string;
  isUserBound?: boolean;
  showFolderPicker?: boolean;
  historyReady?: boolean;
  historyFallback?: ReactNode;
  onHistoryRefreshFailed: () => void;
}

export function ChatView({ sessionId, initialMessages = [], messagesVersion = 0, initialHasMore = false, initialNextCursor, modelName, modelSelectionId, modelDisplayName, initialEffort, providerId, initialPermissionProfile, agentId, isUserBound = false, showFolderPicker = false, historyReady = true, historyFallback, onHistoryRefreshFailed }: ChatViewProps) {
  const reduceMotion = useReducedMotion();
  const { setStreamingSessionId, workingDirectory, setWorkingDirectory, setPendingApprovalSessionId, setIsUserBound: setPanelIsUserBound } = usePanel();
  const [localIsUserBound, setLocalIsUserBound] = useState(isUserBound);
  const { draft, clearDraft, updateDraft, isLoading: loadingDraft, loadFailed, loadDraft } = useDraft({ sessionId });
  const { t } = useTranslation();
  const { isElectron, openNativePicker } = useNativeFolderPicker();
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const searchParams = useSearchParams();
  const router = useAppRouter();
  const { update: updateLastConversationConfig } = useLastConversationConfig();

  const prefill = searchParams.get('prefill') || undefined;
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [sessionSearchQuery, setSessionSearchQuery] = useState('');
  const [sessionSearchMatches, setSessionSearchMatches] = useState<InSessionMatch[]>([]);
  const [sessionSearchTotal, setSessionSearchTotal] = useState(0);
  const [sessionSearchIndex, setSessionSearchIndex] = useState(0);
  const sessionSearchOpenRef = useRef(false);
  sessionSearchOpenRef.current = sessionSearchOpen;
  const [permissionProfile, setPermissionProfile] = useState<'default' | 'relaxed' | 'full_access'>(initialPermissionProfile || 'default');

  const [hasMore, setHasMore] = useState(initialHasMore);
  const [nextCursor, setNextCursor] = useState(initialNextCursor);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const [mode, setMode] = useState('code');
  const [currentModel, setCurrentModel] = useState(() => modelName || '');
  const [currentModelSelectionId, setCurrentModelSelectionId] = useState(modelSelectionId || '');
  const [currentModelDisplayName, setCurrentModelDisplayName] = useState(modelDisplayName || '');
  const [currentProviderId, setCurrentProviderId] = useState(() => providerId || '');
  const [selectedEffort, setSelectedEffort] = useState<string | undefined>(initialEffort || undefined);
  const selectedEffortRef = useRef<string | undefined>(initialEffort || undefined);
  const [modelSupportsEffort, setModelSupportsEffort] = useState(false);
  const [currentAgentId, setCurrentAgentId] = useState<string | undefined>(agentId);
  const [configurationApplied, setConfigurationApplied] = useState(historyReady);
  const ready = historyReady && configurationApplied;
  const [rollingBack, setRollingBack] = useState(false);
  const canSend = ready && !rollingBack;
  const { restoreInputRef, restoreRollback, retryRestore, retry, dismiss } = useRollbackInput(sessionId, ready && !loadingDraft);
  const restoreInput = useCallback<RestoreInput>(input => restoreInputRef.current?.restore(input), [restoreInputRef]);

  const updateSharedConversationConfig = useCallback((overrides: Partial<{
    agentId: string;
    providerId: string;
    modelSelectionId: string;
    model: string;
    effort: string | undefined;
    permissionProfile: 'default' | 'relaxed' | 'full_access';
  }>) => {
    const nextAgentId = overrides.agentId ?? currentAgentId;
    if (!nextAgentId) return;
    updateLastConversationConfig({
      agentId: nextAgentId,
      providerId: overrides.providerId ?? currentProviderId,
      modelSelectionId: overrides.modelSelectionId ?? currentModelSelectionId,
      model: overrides.model ?? currentModel,
      effort: Object.prototype.hasOwnProperty.call(overrides, 'effort')
        ? overrides.effort
        : selectedEffort,
      permissionProfile: overrides.permissionProfile ?? permissionProfile,
    });
  }, [currentAgentId, currentModel, currentModelSelectionId, currentProviderId, permissionProfile, selectedEffort, updateLastConversationConfig]);

  useEffect(() => { setCurrentModel(modelName || ''); }, [modelName]);
  useEffect(() => { setCurrentModelSelectionId(modelSelectionId || ''); }, [modelSelectionId]);
  useEffect(() => { setCurrentModelDisplayName(modelDisplayName || ''); }, [modelDisplayName]);
  useEffect(() => { setCurrentProviderId(providerId || ''); }, [providerId]);
  useEffect(() => {
    const effort = initialEffort || undefined;
    selectedEffortRef.current = effort;
    setSelectedEffort(effort);
  }, [initialEffort]);
  useEffect(() => { setPermissionProfile(initialPermissionProfile || 'default'); }, [initialPermissionProfile]);
  useEffect(() => { setCurrentAgentId(agentId); }, [agentId]);
  useEffect(() => { setLocalIsUserBound(isUserBound); }, [isUserBound]);
  // Enable sends only on the render after the loaded configuration is applied.
  useEffect(() => { setConfigurationApplied(historyReady); }, [historyReady]);

  useEffect(() => { loadLastGenerated(sessionId); }, [sessionId]);

  // Stream snapshot from the manager — drives all streaming UI
  const [streamSnapshot, setStreamSnapshot] = useState<SessionStreamSnapshot | null>(
    () => getSnapshot(sessionId)
  );

  const pendingQuestions = streamSnapshot?.pendingQuestions ?? [];

  const {
    handleAnswerQuestion,
    handleDismissQuestion,
  } = useChatQuestions(sessionId, pendingQuestions);

  const isStreaming =
    streamSnapshot?.phase === 'active' ||
    streamSnapshot?.phase === 'reconnecting';
  const webSocketConnectionState = useRuntimeWebSocketConnection();
  const isWebSocketReconnecting = shouldShowWebSocketReconnecting(
    streamSnapshot?.phase,
    webSocketConnectionState,
  );
  const streamingBlocks = streamSnapshot?.streamingBlocks ?? [];
  const pendingPermission = streamSnapshot?.pendingPermission ?? null;
  const permissionResolved = streamSnapshot?.permissionResolved ?? null;

  const pendingImageNoticesRef = useRef<string[]>([]);

  // Durable interruption state (latest generation), projected by the server.
  // History messages alone cannot distinguish a blank interrupted answer from
  // a final one, so the recovery entry point is driven by this projection.
  const [interruption, setInterruption] = useState<ChatInterruptionState | null>(null);
  const loadInterruption = useCallback(async () => {
    try {
      const res = await fetch(`/api/chat/sessions/${sessionId}/interruption`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json() as { interruption?: ChatInterruptionState | null };
      setInterruption(data.interruption ?? null);
    } catch { /* keep the conversation usable if the projection is unavailable */ }
  }, [sessionId]);
  useEffect(() => {
    if (!ready) return;
    if (isStreaming) {
      // A live stream (including a just-started continuation) owns the UI.
      setInterruption(null);
      return;
    }
    void loadInterruption();
  }, [ready, isStreaming, loadInterruption]);
  const handleContinued = useCallback(() => {
    setInterruption(null);
    window.dispatchEvent(new CustomEvent('session-updated'));
  }, []);

  const handleSelectFolder = useCallback(async () => {
    if (isElectron) {
      const picked = await openNativePicker({ title: t('folderPicker.title') });
      if (picked) {
        if (!localIsUserBound) {
          setWorkingDirectory(picked);
          localStorage.setItem("zerone:last-working-directory", picked);
          fetch(`/api/chat/sessions/${sessionId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ working_directory: picked }),
          }).then(() => {
            setLocalIsUserBound(true);
            setPanelIsUserBound(true);
            window.dispatchEvent(new Event('refresh-file-tree'));
            window.dispatchEvent(new CustomEvent('session-updated'));
          }).catch(() => { /* silent */ });
        }
      }
    } else {
      setFolderPickerOpen(true);
    }
  }, [isElectron, openNativePicker, t, localIsUserBound, sessionId, setWorkingDirectory, setPanelIsUserBound]);

  const handleFolderPickerSelect = useCallback((picked: string) => {
    if (!localIsUserBound) {
      setWorkingDirectory(picked);
      localStorage.setItem("zerone:last-working-directory", picked);
      fetch(`/api/chat/sessions/${sessionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ working_directory: picked }),
      }).then(() => {
        setLocalIsUserBound(true);
        setPanelIsUserBound(true);
        window.dispatchEvent(new Event('refresh-file-tree'));
        window.dispatchEvent(new CustomEvent('session-updated'));
      }).catch(() => { /* silent */ });
    }
    setFolderPickerOpen(false);
  }, [localIsUserBound, sessionId, setWorkingDirectory, setPanelIsUserBound]);

  const handleModeChange = useCallback((newMode: string) => {
    setMode(newMode);
    if (sessionId) {
      fetch(`/api/chat/sessions/${sessionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: newMode }),
      }).then(() => {
        window.dispatchEvent(new CustomEvent('session-updated'));
      }).catch(() => { /* silent */ });

      fetch('/api/chat/mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, mode: newMode }),
      }).catch(() => { /* silent */ });
    }
  }, [sessionId]);

  const handleProviderModelChange = useCallback((newProviderId: string, model: string, selectionId: string) => {
    setCurrentProviderId(newProviderId);
    setCurrentModel(model);
    setCurrentModelSelectionId(selectionId);
    setModelSupportsEffort(false);
    updateSharedConversationConfig({
      providerId: newProviderId,
      model,
      modelSelectionId: selectionId,
      effort: undefined,
    });
    fetch(`/api/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, provider_id: newProviderId, model_selection_id: selectionId }),
    }).catch(() => { });
  }, [sessionId, updateSharedConversationConfig]);

  const handleModelDisplayNameResolved = useCallback((displayName: string) => {
    setCurrentModelDisplayName(displayName);
    updateCachedSessionModelDisplayName(sessionId, displayName);
  }, [sessionId]);

  const handleEffortChange = useCallback((effort: string | undefined) => {
    if (selectedEffortRef.current === effort) return;
    selectedEffortRef.current = effort;
    setSelectedEffort(effort);
    updateSharedConversationConfig({ effort });
    fetch(`/api/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ effort: effort ?? '' }),
    }).catch(() => { /* keep the local choice if persistence is temporarily unavailable */ });
  }, [sessionId, updateSharedConversationConfig]);

  const handlePermissionProfileChange = useCallback((profile: 'default' | 'relaxed' | 'full_access') => {
    setPermissionProfile(profile);
    updateSharedConversationConfig({ permissionProfile: profile });
  }, [updateSharedConversationConfig]);

  // ── Extracted hooks ──

  const { sendMessage, sendMessageRef, initMetaRef } = useChatSendMessage({
    enabled: canSend,
    sessionId,
    mode,
    currentModel,
    currentProviderId,
    selectedEffort: modelSupportsEffort ? selectedEffort : undefined,
    handleModeChange,
    pendingImageNoticesRef,
    messages,
    setMessages,
  });

  const { queue, editing, editMessage, cancelMessage, steerQueuedMessage } = useMessageQueue(sessionId);
  useMessageQueueDrain(canSend ? sessionId : null, sendMessage);

  useStreamSubscription({
    sessionId,
    setStreamSnapshot,
    setStreamingSessionId,
    setPendingApprovalSessionId,
    setMessages,
  });

  const recoveredDraft = useAutoSendMessage({
    enabled: canSend,
    sessionId,
    initialMessagesLength: initialMessages.length,
    sendMessageRef,
  });

  useChatSideEffects({
    sessionId,
    sendMessageRef,
    pendingImageNoticesRef,
  });

  // 按 page.tsx 的 messagesVersion 同步 internal messages state：父组件每次权威刷新
  // （cache 加载 / revalidate 完成）都会 bump version，检测到版本变化即重新同步。
  // streaming 期间父组件不会 bump（子组件的 setMessages 不回传 page），因此不会覆盖
  // streaming 产生的临时态。解决了原 initializedRef 永久锁阻止权威更新传入的问题。
  const syncedVersionRef = useRef(-1);
  useEffect(() => {
    if (messagesVersion !== syncedVersionRef.current) {
      syncedVersionRef.current = messagesVersion;
      setMessages(initialMessages);
    }
  }, [messagesVersion, initialMessages]);

  useEffect(() => { setHasMore(initialHasMore); }, [initialHasMore]);
  useEffect(() => { setNextCursor(initialNextCursor); }, [initialNextCursor, messagesVersion]);

  const focusSearchMessage = useCallback(async (messageId: string) => {
    if (!ready) return;
    let element = document.getElementById(`msg-${messageId}`);
    if (!element) {
      const response = await fetch(`/api/chat/sessions/${sessionId}/messages?around=${encodeURIComponent(messageId)}`);
      if (!response.ok) return;
      const data = await response.json();
      setMessages(data.messages ?? []);
      setHasMore(Boolean(data.hasMore));
      setNextCursor(data.nextCursor);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      element = document.getElementById(`msg-${messageId}`);
    }
    element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [sessionId, ready]);

  useEffect(() => {
    if (!ready) return;
    const target = searchParams.get('message');
    if (!target) return;
    focusSearchMessage(target).finally(() => {
      const next = new URL(window.location.href);
      next.searchParams.delete('message');
      router.replace(`${next.pathname}${next.search}`);
    });
  }, [ready, focusSearchMessage, router, searchParams]);

  useEffect(() => {
    const toggleSearch = () => {
      const nextOpen = !sessionSearchOpenRef.current;
      sessionSearchOpenRef.current = nextOpen; setSessionSearchOpen(nextOpen);
      if (!nextOpen) setSessionSearchQuery('');
    };
    const keydown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLocaleLowerCase() !== 'f') return;
      if (document.body.dataset.searchSurface === 'file') return;
      event.preventDefault(); toggleSearch();
    };
    const openSearch = (event: Event) => {
      const shouldToggle = Boolean((event as CustomEvent<{ toggle?: boolean }>).detail?.toggle);
      if (shouldToggle) {
        toggleSearch();
        return;
      }
      sessionSearchOpenRef.current = true;
      setSessionSearchOpen(true);
    };
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('open-session-search', openSearch);
    return () => {
      window.removeEventListener('keydown', keydown, true);
      window.removeEventListener('open-session-search', openSearch);
    };
  }, []);

  useEffect(() => {
    if (!ready || !sessionSearchOpen || !sessionSearchQuery.trim()) {
      setSessionSearchMatches([]);
      setSessionSearchTotal(0);
      setSessionSearchIndex(0);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/search/sessions/${sessionId}?q=${encodeURIComponent(sessionSearchQuery.trim())}`,
          { signal: controller.signal },
        );
        if (!response.ok) throw new Error('search failed');
        const data = await response.json();
        const nextMatches = data.results ?? [];
        setSessionSearchMatches(nextMatches);
        setSessionSearchTotal(data.total ?? nextMatches.length);
        setSessionSearchIndex(0);
        if (nextMatches[0]) focusSearchMessage(nextMatches[0].messageId);
      } catch {
        if (!controller.signal.aborted) {
          setSessionSearchMatches([]);
          setSessionSearchTotal(0);
        }
      }
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [ready, focusSearchMessage, sessionId, sessionSearchOpen, sessionSearchQuery]);

  useSessionSearchStateBroadcast(sessionId, sessionSearchOpen);

  const moveSessionSearch = useCallback((direction: 1 | -1) => {
    if (!sessionSearchMatches.length) return;
    const next = (sessionSearchIndex + direction + sessionSearchMatches.length) % sessionSearchMatches.length;
    setSessionSearchIndex(next);
    focusSearchMessage(sessionSearchMatches[next].messageId);
  }, [focusSearchMessage, sessionSearchIndex, sessionSearchMatches]);

  const loadEarlierMessages = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore || !nextCursor) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      let res = await fetch(`/api/chat/sessions/${sessionId}/messages?limit=${MESSAGE_PAGE_SIZE}&cursor=${encodeURIComponent(nextCursor)}`);
      const reload = res.status === 409;
      if (reload) res = await fetch(`/api/chat/sessions/${sessionId}/messages?limit=${MESSAGE_PAGE_SIZE}`);
      if (!res.ok) return;
      const data: MessagesResponse = await res.json();
      setHasMore(data.hasMore ?? false);
      setNextCursor(data.nextCursor);
      if (reload) {
        setMessages(data.messages);
      } else if (data.messages.length > 0) {
        setMessages(prev => [...data.messages, ...prev]);
      }
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [sessionId, nextCursor, hasMore]);

  const stopStreaming = useCallback(() => { stopStream(sessionId); }, [sessionId]);

  const applyRollback = useCallback(async (promptToRestore?: string | null) => {
    // A newer stream owns its subscription, but the old branch is never valid
    // after a successful commit. Retain only pending sends, not cached history.
    if (clearStreamAfterRollback(sessionId)) {
      clearPendingUserMessages(sessionId);
      setStreamSnapshot(null);
    }
    invalidateSessionCache(sessionId);
    try {
      const res = await fetch(`/api/chat/sessions/${sessionId}/messages?limit=${MESSAGE_PAGE_SIZE}&_t=${Date.now()}`);
      const data: MessagesResponse | null = res.ok ? await res.json() : null;
      if (!Array.isArray(data?.messages)) throw new Error('Invalid rollback history');
      setMessages(mergeSessionHistory(sessionId, [], data.messages, { matchCachedUserEchoes: false }).messages);
      setHasMore(Boolean(data.hasMore));
      setNextCursor(data.nextCursor);
    } catch {
      if (restoreInputRef.current) onHistoryRefreshFailed();
    }
    window.dispatchEvent(new CustomEvent('session-updated'));
    await restoreRollback(promptToRestore);
  }, [sessionId, setStreamSnapshot, restoreRollback, restoreInputRef, onHistoryRefreshFailed]);

  const handleRollback = useCallback<RollbackHandler>(async source => {
    if (!canSend || loadingDraft || retry || isStreaming || isStreamActive(sessionId)
        || pendingRollback(sessionId) || !restoreInputRef.current?.canRestore()) return false;
    setRollingBack(true);
    try {
      return await triggerUndo(sessionId, () => source, applyRollback);
    } finally {
      setRollingBack(false);
    }
  }, [canSend, loadingDraft, retry, isStreaming, sessionId, applyRollback, restoreInputRef]);

  const handlePermissionResponse = useCallback(
    async (decision: 'allow' | 'allow_session' | 'deny', updatedInput?: Record<string, unknown>, denyMessage?: string) => {
      setPendingApprovalSessionId('');
      await respondToPermission(sessionId, decision, updatedInput, denyMessage);
    },
    [sessionId, setPendingApprovalSessionId]
  );

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onPointerDown={() => { document.body.dataset.searchSurface = 'chat'; }}
    >
      {sessionSearchOpen && (
        <SearchFindBar
          query={sessionSearchQuery}
          onQueryChange={setSessionSearchQuery}
          current={sessionSearchIndex}
          total={sessionSearchTotal}
          onPrevious={() => moveSessionSearch(-1)}
          onNext={() => moveSessionSearch(1)}
          onClose={() => {
            setSessionSearchOpen(false);
            setSessionSearchQuery('');
          }}
        />
      )}
      <motion.div
        initial={reduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={reduceMotion ? { duration: 0 } : { duration: 0.16, ease: 'easeOut' }}
        className="flex min-h-0 flex-1"
      >
        {historyFallback ?? <MessageList
          messages={messages}
          streamingBlocks={streamingBlocks}
          isStreaming={isStreaming}
          isWebSocketReconnecting={isWebSocketReconnecting}
          hasMore={hasMore}
          loadingMore={loadingMore}
          onLoadMore={loadEarlierMessages}
          sessionId={sessionId}
          onRollback={handleRollback}
          onRestoreInput={canSend && !loadingDraft ? restoreInput : undefined}
          streamSnapshot={streamSnapshot}
          searchMatchIds={new Set(sessionSearchMatches.map((match) => match.messageId))}
          activeSearchMessageId={sessionSearchMatches[sessionSearchIndex]?.messageId ?? null}
          searchQuery={sessionSearchQuery}
        />}
      </motion.div>
      {interruption && !isStreaming && (
        <ChatInterruptionBanner
          sessionId={sessionId}
          interruption={interruption}
          onContinued={handleContinued}
          onRefresh={() => { void loadInterruption(); }}
        />
      )}
      <SessionTodoCapsule
        sessionId={sessionId}
        hidden={!ready || pendingPermission !== null || pendingQuestions.length > 0}
      />
      <PermissionPrompt
        pendingPermission={pendingPermission}
        permissionResolved={permissionResolved}
        onPermissionResponse={handlePermissionResponse}
        toolUses={streamingBlocks.filter(b => b.type === 'tool_use' && !b.isPending).map(b => ({
          id: b.toolId!,
          name: b.toolName!,
          input: JSON.parse(b.content),
        }))}
        permissionProfile={permissionProfile}
      />

      <UserQuestionPanel
        questions={pendingQuestions}
        onAnswer={handleAnswerQuestion}
        onDismiss={handleDismissQuestion}
      />

      {retry && (
        <div className="flex items-center justify-center gap-3 text-sm">
          <span>{t('messageList.rollbackDone')}</span>
          <Button variant="link" size="sm" onClick={retryRestore} disabled={!canSend || isStreaming}>
            {t('message.restoreToInput')}
          </Button>
          <Button variant="ghost" size="sm" onClick={dismiss}>{t('message.discardRollbackInput')}</Button>
        </div>
      )}
      {loadFailed && (
        <div role="alert" className="text-center text-sm">
          {t('messageInput.draftLoadFailed')}
          <Button variant="link" size="sm" onClick={loadDraft}>{t('error.retry')}</Button>
        </div>
      )}
      <MessageInput
        key={sessionId}
        restoreInputRef={restoreInputRef}
        onSend={sendMessage}
        onStop={stopStreaming}
        disabled={!canSend || loadingDraft}
        focusOnSessionReady
        configurationReady={ready}
        isStreaming={isStreaming}
        sessionId={sessionId}
        recoveredDraft={recoveredDraft ?? editing}
        onEditQueued={editMessage}
        queuedMessages={queue}
        onCancelQueued={cancelMessage}
        onSteerQueued={steerQueuedMessage}
        modelName={currentModel}
        modelSelectionId={currentModelSelectionId}
        modelDisplayName={currentModelDisplayName}
        onModelChange={ready ? setCurrentModel : undefined}
        providerId={currentProviderId}
        onProviderModelChange={ready ? handleProviderModelChange : undefined}
        onModelDisplayNameResolved={handleModelDisplayNameResolved}
        workingDirectory={workingDirectory}
        effort={selectedEffort}
        onEffortChange={ready ? handleEffortChange : undefined}
        onEffortSupportChange={setModelSupportsEffort}
        sdkInitMeta={initMetaRef.current}
        prefill={prefill}
        loadingDraft={loadingDraft}
        initialDraft={draft}
        onDraftClear={clearDraft}
        onDraftSave={ready ? updateDraft : undefined}
        onOpenFolder={showFolderPicker ? handleSelectFolder : undefined}
        folderLocked={showFolderPicker ? localIsUserBound : undefined}
        attachFileDisabled={!canSend || loadingDraft}
        permissionProfile={permissionProfile}
        onPermissionChange={handlePermissionProfileChange}
        agentId={currentAgentId}
        onAgentChange={async (id) => {
          const previousAgentId = currentAgentId;
          if (id) {
            setCurrentAgentId(id);
            updateSharedConversationConfig({ agentId: id });
          }
          if (!await persistSessionAgent(sessionId, id, {
            providerId: currentProviderId,
            modelSelectionId: currentModelSelectionId,
            model: currentModel,
            effort: selectedEffort,
            permissionProfile,
          })) {
            setCurrentAgentId(previousAgentId);
            if (previousAgentId) updateSharedConversationConfig({ agentId: previousAgentId });
            return;
          }
          window.dispatchEvent(new CustomEvent('session-updated'));
        }}
        messages={messages}
        streamSnapshot={streamSnapshot}
        onLocalUserMessage={(msg) => setMessages((prev) => [...prev, msg])}
        onRollback={handleRollback}
      />

      <p className="text-center text-xs text-muted-foreground pt-0 pb-2 shrink-0">
        {t('messageInput.aiDisclaimer')}
      </p>

      {showFolderPicker && (
        <FolderPicker
          open={folderPickerOpen}
          onOpenChange={setFolderPickerOpen}
          onSelect={handleFolderPickerSelect}
        />
      )}
    </div>
  );
}
