'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import type { Message, MessagesResponse, SessionStreamSnapshot } from '@/types';
import { MessageList } from './MessageList';
import { MessageInput } from './MessageInput';
import { FolderPicker } from './FolderPicker';
import { ChatToolbar } from './ChatToolbar';
import { ChatFilePanel } from './ChatFilePanel';
import { PreviewPanel } from '@/components/layout/panels/PreviewPanel';
import { usePanel } from '@/hooks/usePanel';
import { useNativeFolderPicker } from '@/hooks/useNativeFolderPicker';
import { useTranslation } from '@/hooks/useTranslation';
import { PermissionPrompt } from './PermissionPrompt';
import { loadLastGenerated } from '@/lib/image-ref-store';
import { useStreamSubscription } from '@/hooks/useStreamSubscription';
import { useAutoSendMessage } from '@/hooks/useAutoSendMessage';
import { useChatSideEffects } from '@/hooks/useChatSideEffects';
import { useDraft } from '@/hooks/useDraft';
import { useChatQuestions } from '@/hooks/useChatQuestions';
import { useChatSendMessage } from '@/hooks/useChatSendMessage';
import {
  stopStream,
  getSnapshot,
  clearSnapshot,
  respondToPermission,
} from '@/lib/stream-session-manager';
import { UserQuestionPanel } from './UserQuestionPanel';

interface ChatViewProps {
  sessionId: string;
  initialMessages?: Message[];
  initialHasMore?: boolean;
  modelName?: string;
  providerId?: string;
  initialPermissionProfile?: 'default' | 'relaxed' | 'full_access';
  agentId?: string;
  isUserBound?: boolean;
  showFolderPicker?: boolean;
}

export function ChatView({ sessionId, initialMessages = [], initialHasMore = false, modelName, providerId, initialPermissionProfile, agentId, isUserBound = false, showFolderPicker = false }: ChatViewProps) {
  const { setStreamingSessionId, workingDirectory, setWorkingDirectory, extraDirectories, setExtraDirectories, setPendingApprovalSessionId, setIsUserBound: setPanelIsUserBound, fileTreeOpen, previewOpen, previewFile, setPreviewOpen, setPreviewFile, setMaxPreviewWidth } = usePanel();
  const [localIsUserBound, setLocalIsUserBound] = useState(isUserBound);
  const { draft, clearDraft, updateDraft } = useDraft({ sessionId });
  const { t } = useTranslation();
  const { isElectron, openNativePicker } = useNativeFolderPicker();
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const searchParams = useSearchParams();

  const contentAreaRef = useRef<HTMLDivElement>(null);

  const CONVERSATION_MIN_WIDTH = 320;
  const PREVIEW_MIN_WIDTH = 280;

  const [fileTreeCurrentWidth, setFileTreeCurrentWidth] = useState(() => {
    try { return parseInt(localStorage.getItem("yione:file-tree-width") || "240", 10); } catch { return 240; }
  });

  useEffect(() => {
    const update = () => {
      try { setFileTreeCurrentWidth(parseInt(localStorage.getItem("yione:file-tree-width") || "240", 10)); } catch {}
    };
    const handler = () => update();
    window.addEventListener("file-tree-resized", handler);
    return () => window.removeEventListener("file-tree-resized", handler);
  }, []);

  const maxPreviewWidth = (() => {
    const w = window.innerWidth - 240 - (fileTreeOpen ? fileTreeCurrentWidth : 0) - CONVERSATION_MIN_WIDTH - 12;
    return Math.max(PREVIEW_MIN_WIDTH, w);
  })();

  useEffect(() => {
    setMaxPreviewWidth(maxPreviewWidth);
  }, [maxPreviewWidth, setMaxPreviewWidth]);

  useEffect(() => {
    if (maxPreviewWidth < PREVIEW_MIN_WIDTH && previewOpen) {
      setPreviewOpen(false);
      setPreviewFile(null);
    }
  }, [maxPreviewWidth, previewOpen, setPreviewOpen, setPreviewFile]);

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
  const [currentModel, setCurrentModel] = useState(() => modelName || (typeof window !== 'undefined' ? localStorage.getItem('yione:last-model') : null) || 'sonnet');
  const [currentProviderId, setCurrentProviderId] = useState(() => providerId || (typeof window !== 'undefined' ? localStorage.getItem('yione:last-provider-id') : null) || '');
  const [selectedEffort, setSelectedEffort] = useState<string | undefined>(undefined);
  const [currentAgentId, setCurrentAgentId] = useState<string | undefined>(agentId);

  // Sync model/provider when session data loads
  useEffect(() => { if (modelName) setCurrentModel(modelName); }, [modelName]);
  useEffect(() => { if (providerId) setCurrentProviderId(providerId); }, [providerId]);

  useEffect(() => { if (initialPermissionProfile) setPermissionProfile(initialPermissionProfile); }, [initialPermissionProfile]);

  // Restore session-scoped last-generated images from sessionStorage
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

  const isStreaming = streamSnapshot?.phase === 'active' || streamSnapshot?.phase === 'stopped';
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
          localStorage.setItem("yione:last-working-directory", picked);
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
      localStorage.setItem("yione:last-working-directory", picked);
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

  const handleProviderModelChange = useCallback((newProviderId: string, model: string) => {
    setCurrentProviderId(newProviderId);
    setCurrentModel(model);
    fetch(`/api/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, provider_id: newProviderId }),
    }).catch(() => { });
  }, [sessionId]);

  // ── Extracted hooks ──

  const { sendMessage, sendMessageRef, initMetaRef } = useChatSendMessage({
    sessionId,
    mode,
    currentModel,
    currentProviderId,
    selectedEffort,
    handleModeChange,
    isStreaming,
    pendingImageNoticesRef,
    setMessages,
  });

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

  const initializedRef = useRef(false);
  useEffect(() => {
    if (initialMessages.length > 0 && !initializedRef.current) {
      initializedRef.current = true;
      setMessages(initialMessages);
    }
  }, [initialMessages]);

  useEffect(() => { setHasMore(initialHasMore); }, [initialHasMore]);

  const loadEarlierMessages = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore || messages.length === 0) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const earliest = messages[0];
      const earliestRowId = (earliest as Message & { _rowid?: number })._rowid;
      if (!earliestRowId) return;
      const res = await fetch(`/api/chat/sessions/${sessionId}/messages?limit=100&before=${earliestRowId}`);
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
    setStreamSnapshot(null);
    try {
      const res = await fetch(`/api/chat/sessions/${sessionId}/messages?limit=50&_t=${Date.now()}`);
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
    <div className="flex h-full min-h-0 flex-col rounded-xl overflow-hidden border border-border/30 bg-background">
      <ChatToolbar />
      <div className="flex flex-1 min-h-0 overflow-hidden" ref={contentAreaRef}>
        <div className="flex flex-1 flex-col min-w-[320px]">
          <MessageList
            messages={messages}
            streamingBlocks={streamingBlocks}
            isStreaming={isStreaming}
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
            modelName={currentModel}
            onModelChange={setCurrentModel}
            providerId={currentProviderId}
            onProviderModelChange={handleProviderModelChange}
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
            onAgentChange={(id) => setCurrentAgentId(id ?? undefined)}
            extraDirectories={extraDirectories}
            onExtraDirectoriesChange={persistAndNotifyExtraDirs}
            messages={messages}
            streamSnapshot={streamSnapshot}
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
        <PreviewPanel open={previewOpen && !!previewFile} maxWidth={maxPreviewWidth} />
        <ChatFilePanel open={fileTreeOpen} />
      </div>
    </div>
  );
}
