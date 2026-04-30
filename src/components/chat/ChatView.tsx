'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import type { Message, MessagesResponse, FileAttachment, SessionStreamSnapshot } from '@/types';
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
import {
  startStream,
  stopStream,
  getSnapshot,
  respondToPermission,
} from '@/lib/stream-session-manager';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface ChatViewProps {
  sessionId: string;
  initialMessages?: Message[];
  initialHasMore?: boolean;
  modelName?: string;
  providerId?: string;
  initialPermissionProfile?: 'default' | 'full_access';
  agentId?: string;
  isUserBound?: boolean;
}

export function ChatView({ sessionId, initialMessages = [], initialHasMore = false, modelName, providerId, initialPermissionProfile, agentId, isUserBound = false }: ChatViewProps) {
  const { setStreamingSessionId, workingDirectory, setWorkingDirectory, extraDirectories, setExtraDirectories, setPendingApprovalSessionId, setIsUserBound: setPanelIsUserBound, fileTreeOpen, previewOpen, previewFile, setPreviewOpen, setPreviewFile, setMaxPreviewWidth } = usePanel();
  const [localIsUserBound, setLocalIsUserBound] = useState(isUserBound);
  const { draft, clearDraft, updateDraft } = useDraft({ sessionId });
  const { t } = useTranslation();
  const { isElectron, openNativePicker } = useNativeFolderPicker();
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const searchParams = useSearchParams();

  const contentAreaRef = useRef<HTMLDivElement>(null);
  const [contentAreaWidth, setContentAreaWidth] = useState(0);
  useEffect(() => {
    const el = contentAreaRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContentAreaWidth(entry.contentRect.width);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const CONVERSATION_MIN_WIDTH = 480;
  const FILE_TREE_WIDTH = 240;
  const maxPreviewWidth = contentAreaWidth > 0
    ? contentAreaWidth - CONVERSATION_MIN_WIDTH - (fileTreeOpen ? FILE_TREE_WIDTH : 0)
    : 800;

  useEffect(() => {
    setMaxPreviewWidth(maxPreviewWidth);
  }, [maxPreviewWidth, setMaxPreviewWidth]);

  useEffect(() => {
    if (maxPreviewWidth < 320 && previewOpen) {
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
  const [permissionProfile, setPermissionProfile] = useState<'default' | 'full_access'>(initialPermissionProfile || 'default');

  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const [mode, setMode] = useState('code');
  const [currentModel, setCurrentModel] = useState(() => modelName || (typeof window !== 'undefined' ? localStorage.getItem('yione:last-model') : null) || 'sonnet');
  const [currentProviderId, setCurrentProviderId] = useState(() => providerId || (typeof window !== 'undefined' ? localStorage.getItem('yione:last-provider-id') : null) || '');
  const [selectedEffort, setSelectedEffort] = useState<string | undefined>(undefined);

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

  // Pending user questions from AskUserQuestion tool
  const [pendingQuestions, setPendingQuestions] = useState<Array<{
    questionId: string;
    question: string;
    options?: string[];
  }>>([]);

  // Derive rendering state from snapshot
  const isStreaming = streamSnapshot?.phase === 'active';
  const streamingBlocks = streamSnapshot?.streamingBlocks ?? [];
  const statusText = streamSnapshot?.statusText;
  const pendingPermission = streamSnapshot?.pendingPermission ?? null;
  const permissionResolved = streamSnapshot?.permissionResolved ?? null;

  // Pending image generation notices
  const pendingImageNoticesRef = useRef<string[]>([]);
  const sendMessageRef = useRef<(content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string) => Promise<void>>(undefined);
  const initMetaRef = useRef<{ tools?: unknown; slash_commands?: unknown; skills?: unknown } | null>(null);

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

  useStreamSubscription({
    sessionId,
    setStreamSnapshot,
    setStreamingSessionId,
    setPendingApprovalSessionId,
    setMessages,
  });

  // Listen for user-question events from AskUserQuestion tool
  useEffect(() => {
    const handleUserQuestion = (event: CustomEvent) => {
      const { questionId, question, options } = event.detail;
      setPendingQuestions((prev) => [...prev, { questionId, question, options }]);
    };

    window.addEventListener('user-question', handleUserQuestion as EventListener);
    return () => {
      window.removeEventListener('user-question', handleUserQuestion as EventListener);
    };
  }, []);

  // Handle user answer to a question
  const handleAnswerQuestion = useCallback(async (questionId: string, answer: string) => {
    setPendingQuestions((prev) => prev.filter((q) => q.questionId !== questionId));
    
    try {
      await fetch('/api/chat/question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId, answer }),
      });
    } catch (error) {
      console.error('[ChatView] Failed to answer question:', error);
    }
  }, []);

  // Handle user dismissing a question
  const handleDismissQuestion = useCallback(async (questionId: string) => {
    setPendingQuestions((prev) => prev.filter((q) => q.questionId !== questionId));

    try {
      await fetch('/api/chat/question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId, dismiss: true }),
      });
    } catch (error) {
      console.error('[ChatView] Failed to dismiss question:', error);
    }
  }, []);

  const initializedRef = useRef(false);
  const autoSendTriggeredRef = useRef(false);
  useEffect(() => {
    if (initialMessages.length > 0 && !initializedRef.current) {
      initializedRef.current = true;
      setMessages(initialMessages);
    }
  }, [initialMessages]);

  useChatSideEffects({
    sessionId,
    sendMessageRef,
    pendingImageNoticesRef,
  });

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

  const handleRollback = useCallback((keepUpToRowid: number, promptToRestore?: string | null) => {
    if (isStreaming) {
      stopStream(sessionId);
    }
    setMessages(prev => {
      const idx = prev.findIndex(m => (m as Message & { _rowid?: number })._rowid === keepUpToRowid);
      if (idx >= 0) {
        return prev.slice(0, idx + 1);
      }
      return prev;
    });
    fetch(`/api/chat/sessions/${sessionId}/messages?limit=50`)
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (data?.messages) {
          setMessages(data.messages);
        }
      })
      .catch(() => { });
    window.dispatchEvent(new CustomEvent('session-updated'));
    if (promptToRestore) {
      window.dispatchEvent(new CustomEvent('restore-input', { detail: promptToRestore }));
    }
  }, [sessionId, isStreaming]);

  const handleRegenerate = useCallback(async () => {
    if (isStreaming) return;
    if (messages.length < 2) return;

    const lastMsg = messages[messages.length - 1];
    if (lastMsg.role !== 'assistant') return;

    const prevUser = [...messages].reverse().find(m => m.role === 'user' && m._rowid);
    if (!prevUser || !prevUser._rowid) return;

    const rawContent = prevUser.content.replace(/^<!--files:\[.*?\]-->/, '');
    const filesMeta = prevUser.content.match(/^<!--files:(\[.*?\])-->/)?.[1];

    let files: FileAttachment[] | undefined;
    if (filesMeta) {
      try {
        const parsed = JSON.parse(filesMeta);
        files = parsed.map((f: Record<string, unknown>) => ({
          id: f.id as string,
          name: f.name as string,
          type: f.type as string,
          size: f.size as number,
          data: f.data as string | undefined,
        }));
      } catch { /* ignore */ }
    }

    const res = await fetch('/api/chat/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, rowid: prevUser._rowid }),
    });
    const data = await res.json();
    if (!data.success) return;

    if (isStreaming) stopStream(sessionId);
    setMessages(prev => {
      const idx = prev.findIndex(m => m._rowid === prevUser._rowid);
      if (idx >= 0) return prev.slice(0, idx + 1);
      return prev;
    });
    window.dispatchEvent(new CustomEvent('session-updated'));
    sendMessageRef.current?.(rawContent, files);
  }, [isStreaming, messages, sessionId]);

  const handlePermissionResponse = useCallback(
    async (decision: 'allow' | 'allow_session' | 'deny', updatedInput?: Record<string, unknown>, denyMessage?: string) => {
      setPendingApprovalSessionId('');
      await respondToPermission(sessionId, decision, updatedInput, denyMessage);
    },
    [sessionId, setPendingApprovalSessionId]
  );

  const sendMessage = useCallback(
    async (content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string) => {
      if (isStreaming) return;

      const displayUserContent = displayOverride || content;
      let displayContent = displayUserContent;
      if (files && files.length > 0) {
        const fileMeta = files.map(f => ({
          id: f.id,
          name: f.name,
          type: f.type,
          size: f.size,
          ...(f.type.startsWith('image/') ? { data: f.data } : {}),
        }));
        displayContent = `<!--files:${JSON.stringify(fileMeta)}-->${displayUserContent}`;
      }

      const userMessage: Message = {
        id: 'temp-' + Date.now(),
        session_id: sessionId,
        role: 'user',
        content: displayContent,
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMessage]);

      const notices = pendingImageNoticesRef.current.length > 0
        ? [...pendingImageNoticesRef.current]
        : undefined;
      if (notices) pendingImageNoticesRef.current = [];

      startStream({
        sessionId,
        content,
        mode,
        model: currentModel,
        providerId: currentProviderId,
        files,
        userPromptAppend,
        pendingImageNotices: notices,
        effort: selectedEffort,
        displayOverride,
        onModeChanged: (sdkMode) => {
          const uiMode = sdkMode === 'plan' ? 'plan' : 'code';
          handleModeChange(uiMode);
        },
        sendMessageFn: (retryContent: string, retryFiles?: FileAttachment[]) => {
          sendMessageRef.current?.(retryContent, retryFiles);
        },
        onInitMeta: (meta) => {
          initMetaRef.current = meta;
          console.log('[ChatView] SDK init meta received:', meta);
        },
        onSkillsUpdated: (data) => {
          if (initMetaRef.current && data.skills) {
            initMetaRef.current = {
              ...initMetaRef.current,
              skills: data.skills,
            };
            console.log('[ChatView] SDK skills updated:', data);
          }
        },
      });
    },
    [sessionId, isStreaming, mode, currentModel, currentProviderId, selectedEffort, handleModeChange]
  );

  sendMessageRef.current = sendMessage;

  useEffect(() => {
    return () => {
      if (dirChangeTimerRef.current) {
        clearTimeout(dirChangeTimerRef.current);
      }
    };
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ChatToolbar />
      <div className="flex flex-1 min-h-0 overflow-hidden" ref={contentAreaRef}>
        <div className="flex flex-1 flex-col min-w-[480px]">
          <MessageList
            messages={messages}
            streamingBlocks={streamingBlocks}
            isStreaming={isStreaming}
            statusText={statusText}
            onForceStop={stopStreaming}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={loadEarlierMessages}
            sessionId={sessionId}
            onRollback={handleRollback}
            onRegenerate={handleRegenerate}
          />
          <PermissionPrompt
            pendingPermission={pendingPermission}
            permissionResolved={permissionResolved}
            onPermissionResponse={handlePermissionResponse}
            toolUses={streamingBlocks.filter(b => b.type === 'tool_use').map(b => ({
              id: b.toolId!,
              name: b.toolName!,
              input: JSON.parse(b.content),
            }))}
            permissionProfile={permissionProfile}
          />

          {/* User Questions from AskUserQuestion tool */}
          {pendingQuestions.length > 0 && (
            <div className="mx-auto w-full max-w-3xl space-y-2">
              {pendingQuestions.map((q) => (
                <Alert key={q.questionId} className="gap-3 bg-card px-4 py-3">
                  <div className="col-start-2 space-y-2">
                    <p className="text-sm font-medium leading-snug">{q.question}</p>
                    {q.options && q.options.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-2">
                        {q.options.map((opt) => (
                          <Button
                            key={opt}
                            variant="outline"
                            size="sm"
                            onClick={() => handleAnswerQuestion(q.questionId, opt)}
                          >
                            {opt}
                          </Button>
                        ))}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDismissQuestion(q.questionId)}
                          className="ml-auto text-muted-foreground"
                        >
                          Exit
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <Input
                          type="text"
                          placeholder="Type your answer..."
                          className="text-xs flex-1"
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              const val = (e.target as HTMLInputElement).value.trim();
                              if (val) handleAnswerQuestion(q.questionId, val);
                            }
                          }}
                        />
                        <Button size="sm" onClick={() => {
                          const el = document.querySelector<HTMLInputElement>(`input[data-qid="${q.questionId}"]`);
                          const val = el?.value?.trim();
                          if (val) handleAnswerQuestion(q.questionId, val);
                        }}>
                          Submit
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDismissQuestion(q.questionId)}
                          className="text-muted-foreground"
                        >
                          Exit
                        </Button>
                      </div>
                    )}
                  </div>
                </Alert>
              ))}
            </div>
          )}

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
            onOpenFolder={handleSelectFolder}
            folderLocked={isUserBound}
            attachFileDisabled={isUserBound}
            permissionProfile={permissionProfile}
            onPermissionChange={setPermissionProfile}
            agentId={agentId}
            extraDirectories={extraDirectories}
            onExtraDirectoriesChange={persistAndNotifyExtraDirs}
          />

          <p className="text-center text-xs text-muted-foreground py-1 shrink-0">
            {t('messageInput.aiDisclaimer')}
          </p>

          <FolderPicker
            open={folderPickerOpen}
            onOpenChange={setFolderPickerOpen}
            onSelect={handleFolderPickerSelect}
          />
        </div>
        <PreviewPanel open={previewOpen && !!previewFile} maxWidth={maxPreviewWidth} />
        <ChatFilePanel open={fileTreeOpen} />
      </div>
    </div>
  );
}
