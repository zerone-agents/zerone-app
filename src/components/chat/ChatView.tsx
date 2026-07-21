'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import type { Message, MessagesResponse, SessionStreamSnapshot } from '@/types';
import { MessageList } from './MessageList';
import { MessageInput } from './MessageInput';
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
import { useChatWebSocketConnection } from '@/hooks/useChatWebSocketConnection';
import { useMessageQueue } from '@/hooks/useMessageQueue';
import { useMessageQueueDrain } from '@/hooks/useMessageQueueDrain';
import {
  stopStream,
  getSnapshot,
  clearSnapshot,
  respondToPermission,
} from '@/lib/stream-session-manager';
import { invalidateSessionCache, updateCachedSessionModelDisplayName } from '@/lib/session-cache';
import { shouldShowWebSocketReconnecting } from '@/lib/chat-websocket-status';
import { persistSessionAgent } from '@/lib/session-agent-client';
import { MESSAGE_PAGE_SIZE } from '@/lib/constants';

interface ChatViewProps {
  sessionId: string;
  initialMessages?: Message[];
  messagesVersion?: number;
  initialHasMore?: boolean;
  modelName?: string;
  modelSelectionId?: string;
  modelDisplayName?: string;
  providerId?: string;
  initialPermissionProfile?: 'default' | 'relaxed' | 'full_access';
  agentId?: string;
  isUserBound?: boolean;
  showFolderPicker?: boolean;
}

export function ChatView({ sessionId, initialMessages = [], messagesVersion = 0, initialHasMore = false, modelName, modelSelectionId, modelDisplayName, providerId, initialPermissionProfile, agentId, isUserBound = false, showFolderPicker = false }: ChatViewProps) {
  const { setStreamingSessionId, workingDirectory, setWorkingDirectory, extraDirectories, setExtraDirectories, setPendingApprovalSessionId, setIsUserBound: setPanelIsUserBound } = usePanel();
  const [localIsUserBound, setLocalIsUserBound] = useState(isUserBound);
  const { draft, clearDraft, updateDraft } = useDraft({ sessionId });
  const { t } = useTranslation();
  const { isElectron, openNativePicker } = useNativeFolderPicker();
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const searchParams = useSearchParams();

  const prefill = searchParams.get('prefill') || undefined;
  const dirChangeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persistAndNotifyExtraDirs = useCallback((dirs: string[]) => {
    setExtraDirectories(dirs);
    if (!sessionId) return;
    fetch(`/api/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ extra_directories: dirs }),
    }).catch(() => { /* silent */ });

    if (dirChangeTimerRef.current) {
      clearTimeout(dirChangeTimerRef.current);
    }
    dirChangeTimerRef.current = setTimeout(() => {
      const lines = dirs.length > 0
        ? dirs.map(d => `- ${d}`).join('\n')
        : '(none)';
      const notice = `[System: Your additional working directories have been updated. Current additional directories:\n${lines}\nPlease use these paths for any file operations going forward.]`;
      fetch('/api/chat/system-notice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, content: notice }),
      }).catch(() => { /* silent */ });
      dirChangeTimerRef.current = null;
    }, 3000);
  }, [sessionId, setExtraDirectories]);
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [permissionProfile, setPermissionProfile] = useState<'default' | 'relaxed' | 'full_access'>(initialPermissionProfile || 'default');

  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const [mode, setMode] = useState('code');
  const [currentModel, setCurrentModel] = useState(() => modelName || (typeof window !== 'undefined' ? localStorage.getItem('zerone:last-model') : null) || 'sonnet');
  const [currentModelSelectionId, setCurrentModelSelectionId] = useState(modelSelectionId || '');
  const [currentModelDisplayName, setCurrentModelDisplayName] = useState(modelDisplayName || '');
  const [currentProviderId, setCurrentProviderId] = useState(() => providerId || (typeof window !== 'undefined' ? localStorage.getItem('zerone:last-provider-id') : null) || '');
  const [selectedEffort, setSelectedEffort] = useState<string | undefined>(undefined);
  const [currentAgentId, setCurrentAgentId] = useState<string | undefined>(agentId);

  // Sync model/provider when session data loads
  useEffect(() => { if (modelName) setCurrentModel(modelName); }, [modelName]);
  useEffect(() => { setCurrentModelSelectionId(modelSelectionId || ''); }, [modelSelectionId]);
  useEffect(() => { setCurrentModelDisplayName(modelDisplayName || ''); }, [modelDisplayName]);
  useEffect(() => { if (providerId) setCurrentProviderId(providerId); }, [providerId]);

  useEffect(() => { if (initialPermissionProfile) setPermissionProfile(initialPermissionProfile); }, [initialPermissionProfile]);

  // Restore session-scoped last-generated images from sessionStorage
  useEffect(() => { loadLastGenerated(sessionId); }, [sessionId]);

  // Stream snapshot from the manager — drives all streaming UI
  const [streamSnapshot, setStreamSnapshot] = useState<SessionStreamSnapshot | null>(
    () => getSnapshot(sessionId)
  );
  const restoredStreamStartedAtRef = useRef(
    streamSnapshot?.phase === 'active' || streamSnapshot?.phase === 'reconnecting'
      ? streamSnapshot.startedAt
      : null,
  );

  const pendingQuestions = streamSnapshot?.pendingQuestions ?? [];

  const {
    handleAnswerQuestion,
    handleDismissQuestion,
  } = useChatQuestions(sessionId, pendingQuestions);

  const isStreaming =
    streamSnapshot?.phase === 'active' ||
    streamSnapshot?.phase === 'reconnecting';
  // A remounted view receives the full accumulated snapshot at once. Passing it
  // to the Markdown stream renderer as animated would replay every character.
  const animateStreamingText = isStreaming
    && streamSnapshot?.startedAt !== restoredStreamStartedAtRef.current;
  const webSocketConnectionState = useChatWebSocketConnection();
  const isWebSocketReconnecting = shouldShowWebSocketReconnecting(
    streamSnapshot?.phase,
    webSocketConnectionState,
  );
  const streamingBlocks = streamSnapshot?.streamingBlocks ?? [];
  const pendingPermission = streamSnapshot?.pendingPermission ?? null;
  const permissionResolved = streamSnapshot?.permissionResolved ?? null;

  const pendingImageNoticesRef = useRef<string[]>([]);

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
        } else if (!extraDirectories.includes(picked) && picked !== workingDirectory) {
          persistAndNotifyExtraDirs([...extraDirectories, picked]);
        }
      }
    } else {
      setFolderPickerOpen(true);
    }
  }, [isElectron, openNativePicker, t, localIsUserBound, workingDirectory, extraDirectories, persistAndNotifyExtraDirs, sessionId, setWorkingDirectory, setPanelIsUserBound]);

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
    } else if (!extraDirectories.includes(picked) && picked !== workingDirectory) {
      persistAndNotifyExtraDirs([...extraDirectories, picked]);
    }
    setFolderPickerOpen(false);
  }, [localIsUserBound, workingDirectory, extraDirectories, persistAndNotifyExtraDirs, sessionId, setWorkingDirectory, setPanelIsUserBound]);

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
    fetch(`/api/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, provider_id: newProviderId, model_selection_id: selectionId }),
    }).catch(() => { });
  }, [sessionId]);

  const handleModelDisplayNameResolved = useCallback((displayName: string) => {
    setCurrentModelDisplayName(displayName);
    updateCachedSessionModelDisplayName(sessionId, displayName);
  }, [sessionId]);

  // ── Extracted hooks ──

  const { sendMessage, sendMessageRef, initMetaRef } = useChatSendMessage({
    sessionId,
    mode,
    currentModel,
    currentProviderId,
    selectedEffort,
    handleModeChange,
    pendingImageNoticesRef,
    setMessages,
  });

  const { queue, cancelMessage } = useMessageQueue(sessionId);
  useMessageQueueDrain(sessionId, sendMessage);

  useStreamSubscription({
    sessionId,
    setStreamSnapshot,
    setStreamingSessionId,
    setPendingApprovalSessionId,
    setMessages,
  });

  useAutoSendMessage({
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

  const loadEarlierMessages = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore || messages.length === 0) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const earliest = messages[0];
      const earliestRowId = (earliest as Message & { _rowid?: number })._rowid;
      if (!earliestRowId) return;
      const res = await fetch(`/api/chat/sessions/${sessionId}/messages?limit=${MESSAGE_PAGE_SIZE}&before=${earliestRowId}`);
      if (!res.ok) return;
      const data: MessagesResponse = await res.json();
      setHasMore(data.hasMore ?? false);
      if (data.messages.length > 0) {
        setMessages(prev => [...data.messages, ...prev]);
      }
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [sessionId, messages, hasMore]);

  const stopStreaming = useCallback(() => { stopStream(sessionId); }, [sessionId]);

  const handleRollback = useCallback(async (keepUpToRowid: number, promptToRestore?: string | null) => {
    if (isStreaming) {
      stopStream(sessionId);
    }
    clearSnapshot(sessionId);
    invalidateSessionCache(sessionId);
    setStreamSnapshot(null);
    try {
      const res = await fetch(`/api/chat/sessions/${sessionId}/messages?limit=${MESSAGE_PAGE_SIZE}&_t=${Date.now()}`);
      const data = res.ok ? await res.json() : null;
      if (data?.messages) {
        setMessages(data.messages);
      }
    } catch { }
    window.dispatchEvent(new CustomEvent('session-updated'));
    if (promptToRestore) {
      let textToRestore = promptToRestore;
      let skillToRestore: string | null = null;
      let filesToRestore: Array<{ id: string; name: string; type: string; size: number; filePath?: string }> | null = null;
      try {
        const parsed = JSON.parse(promptToRestore);
        if (Array.isArray(parsed)) {
          const skillBlock = parsed.find((b: { type: string }) => b.type === 'skill');
          const textBlock = parsed.find((b: { type: string }) => b.type === 'text');
          if (skillBlock && 'name' in skillBlock) skillToRestore = skillBlock.name;
          let rawText = '';
          if (textBlock && 'text' in textBlock) rawText = textBlock.text;
          else if (textBlock && 'content' in textBlock) rawText = textBlock.content;
          if (rawText) {
            const fileMatch = rawText.match(/^<!--files:(.*?)-->\n?/);
            if (fileMatch) {
              try { filesToRestore = JSON.parse(fileMatch[1]); } catch { }
              textToRestore = rawText.slice(fileMatch[0].length);
            } else {
              textToRestore = rawText;
            }
          }
        }
      } catch { }
      window.dispatchEvent(new CustomEvent('restore-input', { detail: textToRestore }));
      if (skillToRestore) {
        window.dispatchEvent(new CustomEvent('restore-badge', { detail: skillToRestore }));
      }
      if (filesToRestore && filesToRestore.length > 0) {
        window.dispatchEvent(new CustomEvent('restore-files', { detail: filesToRestore }));
      }
    }
  }, [sessionId, isStreaming, setStreamSnapshot]);

  const handlePermissionResponse = useCallback(
    async (decision: 'allow' | 'allow_session' | 'deny', updatedInput?: Record<string, unknown>, denyMessage?: string) => {
      setPendingApprovalSessionId('');
      await respondToPermission(sessionId, decision, updatedInput, denyMessage);
    },
    [sessionId, setPendingApprovalSessionId]
  );

  useEffect(() => {
    return () => {
      if (dirChangeTimerRef.current) {
        clearTimeout(dirChangeTimerRef.current);
      }
    };
  }, []);

  return (
    <>
      <MessageList
        messages={messages}
        streamingBlocks={streamingBlocks}
        isStreaming={isStreaming}
        animateStreamingText={animateStreamingText}
        isWebSocketReconnecting={isWebSocketReconnecting}
        hasMore={hasMore}
        loadingMore={loadingMore}
        onLoadMore={loadEarlierMessages}
        sessionId={sessionId}
        onRollback={handleRollback}
        streamSnapshot={streamSnapshot}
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

      <MessageInput
        key={sessionId}
        onSend={sendMessage}
        onStop={stopStreaming}
        disabled={false}
        isStreaming={isStreaming}
        sessionId={sessionId}
        queuedMessages={queue}
        onCancelQueued={cancelMessage}
        modelName={currentModel}
        modelSelectionId={currentModelSelectionId}
        modelDisplayName={currentModelDisplayName}
        onModelChange={setCurrentModel}
        providerId={currentProviderId}
        onProviderModelChange={handleProviderModelChange}
        onModelDisplayNameResolved={handleModelDisplayNameResolved}
        workingDirectory={workingDirectory}
        effort={selectedEffort}
        onEffortChange={setSelectedEffort}
        sdkInitMeta={initMetaRef.current}
        prefill={prefill}
        initialDraft={draft}
        onDraftClear={clearDraft}
        onDraftSave={updateDraft}
        onOpenFolder={showFolderPicker ? handleSelectFolder : undefined}
        folderLocked={showFolderPicker ? localIsUserBound : undefined}
        attachFileDisabled={false}
        permissionProfile={permissionProfile}
        onPermissionChange={setPermissionProfile}
        agentId={currentAgentId}
        onAgentChange={async (id) => {
          if (!await persistSessionAgent(sessionId, id)) return;
          setCurrentAgentId(id ?? undefined);
          window.dispatchEvent(new CustomEvent('session-updated'));
        }}
        extraDirectories={extraDirectories}
        onExtraDirectoriesChange={persistAndNotifyExtraDirs}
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
    </>
  );
}
