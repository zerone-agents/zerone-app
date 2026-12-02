'use client';

import { useEffect, useState, use, Suspense, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { LegacyArchivePanel } from '@/components/chat/LegacyArchivePanel';
import { requireHistoryResponse, SessionHistoryLoadError } from '@/lib/session-history-response';
import type { TranslationKey } from '@/i18n';
import type { Message, ChatSession, MessagesResponse } from '@/types';
import { ChatView } from '@/components/chat/ChatView';
import { ChatToolbar } from '@/components/chat/ChatToolbar';
import { ChatFilePanel } from '@/components/chat/ChatFilePanel';
import { SessionTodoPanel } from '@/components/chat/SessionTodoPanel';
import { SessionGitPanel } from '@/components/chat/SessionGitPanel';
import { FileTree } from '@/components/project/FileTree';
import { PreviewPanel } from '@/components/layout/panels/PreviewPanel';
import { SpinnerGap } from "@/components/ui/icon";
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { showToast } from '@/hooks/useToast';
import { cn } from '@/lib/utils';
import { acknowledgePendingUserMessages, getSessionCache, setSessionCache, type CachedSessionInfo } from '@/lib/session-cache';
import { mergeSessionHistory } from '@/lib/live-stream/reconcile-cache';
import { resolveSessionDirectory } from '@/lib/session-directory';
import { MESSAGE_PAGE_SIZE } from '@/lib/constants';

interface ChatSessionPageProps {
  params: Promise<{ id: string }>;
}

const CONVERSATION_MIN_WIDTH = 320;
const PREVIEW_MIN_WIDTH = 280;

export default function ChatSessionPage({ params }: ChatSessionPageProps) {
  const { id } = use(params);
  const [messages, setMessages] = useState<Message[]>([]);
  const [messagesVersion, setMessagesVersion] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [reload, setReload] = useState(0);
  const [repairing, setRepairing] = useState(false);
  const [repairFailed, setRepairFailed] = useState(false);
  const repairSession = useRef(id);
  repairSession.current = id;
  useEffect(() => { setRepairing(false); setRepairFailed(false); }, [id]);
  const [sessionModel, setSessionModel] = useState<string>('');
  const [sessionModelSelectionId, setSessionModelSelectionId] = useState<string>('');
  const [sessionModelDisplayName, setSessionModelDisplayName] = useState<string>('');
  const [sessionEffort, setSessionEffort] = useState<string>('');
  const [sessionProviderId, setSessionProviderId] = useState<string>('');
  const [sessionInfoLoaded, setSessionInfoLoaded] = useState(false);
  const [sessionPermissionProfile, setSessionPermissionProfile] = useState<'default' | 'relaxed' | 'full_access'>('default');
  const [sessionAgentId, setSessionAgentId] = useState<string | undefined>(undefined);
  const [isUserBound, setIsUserBound] = useState<boolean>(false);
  const { setWorkingDirectory, setWorkspaceDirectory, setSessionId, setSessionTitle: setPanelSessionTitle, setIsUserBound: setPanelIsUserBound, fileTreeOpen, previewOpen, previewFile, setPreviewOpen, setPreviewFile, setMaxPreviewWidth, fileTreeOverlayVisible, setFileTreeOverlayVisible, fileTreeOverlayLocked, setFileTreeOverlayLocked, workingDirectory, workspaceDirectory, resolveBaseDir } = usePanel();
  const { t } = useTranslation();
  const workingDirectoryRef = useRef(workingDirectory);
  const workspaceDirectoryRef = useRef(workspaceDirectory);
  workingDirectoryRef.current = workingDirectory;
  workspaceDirectoryRef.current = workspaceDirectory;

  const applySessionDirectories = useCallback((nextWorkingDirectory: string, nextWorkspaceDirectory: string) => {
    const previousDirectory = resolveSessionDirectory(
      workingDirectoryRef.current,
      workspaceDirectoryRef.current,
    );
    const nextDirectory = resolveSessionDirectory(nextWorkingDirectory, nextWorkspaceDirectory);

    if (workingDirectoryRef.current !== nextWorkingDirectory) {
      workingDirectoryRef.current = nextWorkingDirectory;
      setWorkingDirectory(nextWorkingDirectory);
    }
    if (workspaceDirectoryRef.current !== nextWorkspaceDirectory) {
      workspaceDirectoryRef.current = nextWorkspaceDirectory;
      setWorkspaceDirectory(nextWorkspaceDirectory);
    }
    if (nextWorkingDirectory && previousDirectory !== nextDirectory) {
      localStorage.setItem('zerone:last-working-directory', nextWorkingDirectory);
    }
  }, [setWorkingDirectory, setWorkspaceDirectory]);

  const [fileTreeCurrentWidth, setFileTreeCurrentWidth] = useState(() => {
    try { return parseInt(localStorage.getItem("zerone:file-tree-width") || "240", 10); } catch { return 240; }
  });

  useEffect(() => {
    const handler = () => {
      try { setFileTreeCurrentWidth(parseInt(localStorage.getItem("zerone:file-tree-width") || "240", 10)); } catch {}
    };
    window.addEventListener("file-tree-resized", handler);
    return () => window.removeEventListener("file-tree-resized", handler);
  }, []);

  const [fileTreeOverlayFading, setFileTreeOverlayFading] = useState(false);

  useEffect(() => {
    if (fileTreeOpen) {
      const fadeTimer = setTimeout(() => {
        setFileTreeOverlayFading(true);
      }, 200);
      const removeTimer = setTimeout(() => {
        setFileTreeOverlayVisible(false);
        setFileTreeOverlayLocked(false);
        setFileTreeOverlayFading(false);
      }, 400);
      return () => { clearTimeout(fadeTimer); clearTimeout(removeTimer); };
    }
    setFileTreeOverlayFading(false);
    let raf = 0;
    const handler = (e: MouseEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (fileTreeOverlayLocked) return;
        const panelWidth = fileTreeCurrentWidth || 240;
        const inZone = e.clientX >= window.innerWidth - panelWidth;
        if (!inZone) {
          setFileTreeOverlayVisible(false);
        }
      });
    };
    window.addEventListener('mousemove', handler);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('mousemove', handler); };
  }, [fileTreeOpen, fileTreeOverlayLocked, fileTreeCurrentWidth, setFileTreeOverlayVisible, setFileTreeOverlayLocked]);

  const maxPreviewWidth = useMemo(() => {
    const w = window.innerWidth - 240 - (fileTreeOpen ? fileTreeCurrentWidth : 0) - CONVERSATION_MIN_WIDTH - 12;
    return Math.max(PREVIEW_MIN_WIDTH, w);
  }, [fileTreeOpen, fileTreeCurrentWidth]);

  const prevMaxPreviewWidthRef = useRef(maxPreviewWidth);
  useEffect(() => {
    if (prevMaxPreviewWidthRef.current !== maxPreviewWidth) {
      prevMaxPreviewWidthRef.current = maxPreviewWidth;
      setMaxPreviewWidth(maxPreviewWidth);
    }
  }, [maxPreviewWidth, setMaxPreviewWidth]);

  useEffect(() => {
    if (maxPreviewWidth < PREVIEW_MIN_WIDTH && previewOpen) {
      setPreviewFile(null);
    }
  }, [maxPreviewWidth, previewOpen, setPreviewOpen, setPreviewFile]);

  const handleOverlayFileSelect = useCallback((path: string) => {
    if (maxPreviewWidth < PREVIEW_MIN_WIDTH) {
      showToast({ type: 'warning', message: t('preview.insufficientSpace') });
      return;
    }
    if (previewFile === path) {
      setPreviewFile(null);
    } else {
      setPreviewFile(path);
    }
    setFileTreeOverlayVisible(false);
  }, [previewFile, setPreviewFile, maxPreviewWidth, t, setFileTreeOverlayVisible]);

  const handleOverlayFileAdd = useCallback((path: string) => {
    window.dispatchEvent(new CustomEvent('attach-file-to-chat', { detail: { path, baseDir: resolveBaseDir(path) } }));
  }, [resolveBaseDir]);

  // 权威 messages 更新：bump version 让 ChatView 子组件按版本同步，避免其内部
  // streaming 期间的临时态被覆盖，同时保证 revalidate/cache 刷新能传入内部 state。
  const applyMessages = useCallback((msgs: Message[]) => {
    setMessages(msgs);
    setMessagesVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const cached = getSessionCache(id);

    if (cached) {
      applyMessages(cached.messages);
      setHasMore(cached.hasMore);
      setNextCursor(cached.nextCursor);
      setSessionModel(cached.sessionInfo.model);
      setSessionModelSelectionId(cached.sessionInfo.modelSelectionId || '');
      setSessionModelDisplayName(cached.sessionInfo.modelDisplayName || '');
      setSessionEffort(cached.sessionInfo.effort || '');
      setSessionProviderId(cached.sessionInfo.providerId);
      setSessionPermissionProfile(cached.sessionInfo.permissionProfile);
      setSessionAgentId(cached.sessionInfo.agentId || undefined);
      setIsUserBound(cached.sessionInfo.isUserBound);
      setPanelIsUserBound(cached.sessionInfo.isUserBound);
      applySessionDirectories(
        cached.sessionInfo.workingDirectory,
        cached.sessionInfo.workspaceDirectory,
      );
      setSessionId(id);
      setPanelSessionTitle(cached.sessionInfo.title || t('chat.newConversation'));
      setLoading(true);
      setSessionInfoLoaded(true);
    } else {
      setSessionModel('');
      setSessionModelSelectionId('');
      setSessionModelDisplayName('');
      setSessionEffort('');
      setSessionProviderId('');
      setSessionPermissionProfile('default');
      setSessionAgentId(undefined);
      setSessionInfoLoaded(false);
      setIsUserBound(false);
      setPanelIsUserBound(false);
      setLoading(true);
      applyMessages([]);
      setHasMore(false);
      setNextCursor(undefined);
    }

    async function revalidate() {
      try {
        const cacheAtRequest = getSessionCache(id);
        const [sessionRes, msgRes] = await Promise.all([
          fetch(`/api/chat/sessions/${id}`).then(r => r.ok ? r.json() as Promise<{ session: ChatSession }> : null),
          fetch(`/api/chat/sessions/${id}/messages?limit=${MESSAGE_PAGE_SIZE}`).then(requireHistoryResponse<MessagesResponse>),
        ]);
        if (cancelled) return;
        const latestCache = getSessionCache(id);
        let acknowledgedPendingIds: string[] = [];
        if (msgRes?.messages) {
          // Preserve uncommitted input on navigation as well as generations
          // reconciled while this history request was in flight.
          const preserveCache = latestCache && (latestCache !== cacheAtRequest
            || latestCache.messages.some(message => message.role === 'user' && message.id.startsWith('temp-')));
          const merged = mergeSessionHistory(id, preserveCache ? latestCache.messages : [], msgRes.messages,
            { matchCachedUserEchoes: false });
          msgRes.messages = merged.messages;
          acknowledgedPendingIds = merged.acknowledgedPendingIds;
          if (preserveCache) msgRes.hasMore = msgRes.hasMore || latestCache.hasMore;
        }

        if (!sessionRes && !msgRes) {
          setError('legacy.sessionMissing');
          return;
        }
        setError(null);

        let sessionInfo: CachedSessionInfo | null = null;

        if (sessionRes?.session) {
          const s = sessionRes.session as ChatSession;
          applySessionDirectories(s.working_directory || '', s.workspace_directory || '');
          const userBound = s.is_user_bound || false;
          setIsUserBound(userBound);
          setPanelIsUserBound(userBound);
          setSessionId(id);
          const title = s.title || t('chat.newConversation');
          setPanelSessionTitle(title);
          setSessionModel(s.model || '');
          setSessionModelSelectionId(s.model_selection_id || '');
          const cachedModelDisplayName = cached?.sessionInfo.model === (s.model || '')
            && cached?.sessionInfo.providerId === (s.provider_id || '')
            && (cached?.sessionInfo.modelSelectionId || '') === (s.model_selection_id || '')
            ? cached.sessionInfo.modelDisplayName || ''
            : '';
          setSessionModelDisplayName(cachedModelDisplayName);
          setSessionEffort(s.effort || '');
          setSessionProviderId(s.provider_id || '');
          setSessionPermissionProfile(s.permission_profile || 'default');
          setSessionAgentId(s.agent_id || undefined);

          sessionInfo = {
            title,
            model: s.model || '',
            modelSelectionId: s.model_selection_id || '',
            modelDisplayName: cachedModelDisplayName,
            effort: s.effort || '',
            providerId: s.provider_id || '',
            workspaceDirectory: s.workspace_directory || '',
            workingDirectory: s.working_directory || '',
            permissionProfile: s.permission_profile || 'default',
            agentId: s.agent_id || '',
            isUserBound: userBound,
          };
        }

        if (msgRes?.messages) {
          applyMessages(msgRes.messages);
          setHasMore(msgRes.hasMore ?? false);
          setNextCursor(msgRes.nextCursor);
        }

        if (sessionInfo) {
          setSessionCache(id, {
            messages: msgRes?.messages ?? cached?.messages ?? [],
            hasMore: msgRes?.hasMore ?? false,
            nextCursor: msgRes?.nextCursor,
            sessionInfo,
            cachedAt: Date.now(),
          });
        }
        acknowledgePendingUserMessages(id, acknowledgedPendingIds);
      } catch (failure) {
        if (!cancelled) setError(failure instanceof SessionHistoryLoadError ? failure.translationKey : 'legacy.historyFailed');
      } finally {
        if (!cancelled) {
          setSessionInfoLoaded(true);
          setLoading(false);
        }
      }
    }

    revalidate();

    return () => { cancelled = true; };
  }, [id, reload, setSessionId, setPanelSessionTitle, setPanelIsUserBound, applyMessages, applySessionDirectories, t]);

  async function rebuildSnapshot() {
    setRepairing(true); setRepairFailed(false);
    try {
      const response=await fetch(`/api/chat/sessions/${encodeURIComponent(id)}/import-snapshot`,{method:'POST'});
      if(repairSession.current!==id) return;
      if(!response.ok) {setRepairFailed(true);return;}
      setError(null);setLoading(true);setReload(value=>value+1);
    } catch {if(repairSession.current===id)setRepairFailed(true);} finally {if(repairSession.current===id)setRepairing(false);}
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center space-y-2">
          <p role="alert" className="text-destructive font-medium">{t(error)}</p>
          <Button variant="outline" disabled={repairing} onClick={() => { setError(null); setLoading(true); setReload(value => value + 1); }}>{t('legacy.retry')}</Button>
          {error==='legacy.importRequired' && <Button variant="outline" disabled={repairing} onClick={() => void rebuildSnapshot()}>{t('legacy.rebuild')}</Button>}
          {repairFailed && <p role="alert" className="text-sm text-destructive">{t('legacy.rebuildFailed')}</p>}
          <LegacyArchivePanel key={id} sessionId={id} />
          <Link href="/chat" className="text-sm text-muted-foreground hover:underline">
            {t('legacy.newChat')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col rounded-xl overflow-hidden border border-border/30 bg-background">
      <LegacyArchivePanel
        key={id}
        sessionId={id}
        enabled={!loading}
        renderHeader={trigger => <ChatToolbar>{trigger}</ChatToolbar>}
      />
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className="flex flex-1 flex-col min-w-[320px]">
          <Suspense fallback={<div className="flex h-full items-center justify-center"><SpinnerGap size={32} className="animate-spin text-muted-foreground" /></div>}>
            {loading || !sessionInfoLoaded ? (
              <div className="flex h-full items-center justify-center">
                <SpinnerGap size={32} className="animate-spin text-muted-foreground" />
              </div>
            ) : (
              <ChatView key={id} sessionId={id} initialMessages={messages} messagesVersion={messagesVersion} initialHasMore={hasMore} initialNextCursor={nextCursor} modelName={sessionModel} modelSelectionId={sessionModelSelectionId} modelDisplayName={sessionModelDisplayName} initialEffort={sessionEffort} providerId={sessionProviderId} initialPermissionProfile={sessionPermissionProfile} agentId={sessionAgentId} isUserBound={isUserBound} />
            )}
          </Suspense>
        </div>
        <PreviewPanel open={previewOpen && !!previewFile} maxWidth={maxPreviewWidth} />
        <ChatFilePanel open={fileTreeOpen} />
      </div>
      {(!fileTreeOpen || fileTreeOverlayVisible) && (
          <div
            className={cn(
              "fixed top-11 right-0 bottom-0 flex overflow-hidden rounded-l-lg",
              "transition-[width,opacity] duration-200",
              "shadow-xl border-l border-border/30",
              "z-60 pointer-events-auto bg-background",
            )}
            style={{
              width: fileTreeOverlayFading || (fileTreeOverlayVisible && !fileTreeOverlayLocked) ? fileTreeCurrentWidth : 0,
              opacity: fileTreeOverlayVisible && !fileTreeOverlayLocked && !fileTreeOverlayFading ? 1 : 0,
            }}
          >
            <div className="flex h-full flex-1 flex-col bg-background overflow-hidden">
              <div className="flex-1 min-h-0">
              {fileTreeOverlayVisible && (
                <FileTree
                  workingDirectory={workingDirectory}
                  workspaceDirectory={workspaceDirectory}
                  onFileSelect={handleOverlayFileSelect}
                  onFileAdd={handleOverlayFileAdd}
                />
              )}
              </div>
              <SessionGitPanel />
              <SessionTodoPanel />
            </div>
          </div>
      )}
    </div>
  );
}
