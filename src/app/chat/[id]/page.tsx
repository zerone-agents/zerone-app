'use client';

import { useEffect, useState, use, useCallback, useRef } from 'react';
import { AppLink } from '@/components/layout/AppLink';
import { Button } from '@/components/ui/button';
import { LegacyArchivePanel } from '@/components/chat/LegacyArchivePanel';
import { requireHistoryResponse, SessionHistoryLoadError } from '@/lib/session-history-response';
import type { TranslationKey } from '@/i18n';
import type { Message, ChatSession, MessagesResponse } from '@/types';
import { ChatView } from '@/components/chat/ChatView';
import { ChatToolbar } from '@/components/chat/ChatToolbar';
import { SpinnerGap } from "@/components/ui/icon";
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { acknowledgePendingUserMessages, getSessionCache, setSessionCache, type CachedSessionInfo } from '@/lib/session-cache';
import { mergeSessionHistory } from '@/lib/live-stream/reconcile-cache';
import { resolveSessionDirectory } from '@/lib/session-directory';
import { MESSAGE_PAGE_SIZE } from '@/lib/constants';
import { pendingRollback } from '@/lib/undo-trigger';

interface ChatSessionPageProps {
  params: Promise<{ id: string }>;
}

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
  const { setWorkingDirectory, setWorkspaceDirectory, sessionId: panelSessionId, setSessionId, setSessionTitle: setPanelSessionTitle, setIsUserBound: setPanelIsUserBound, workingDirectory, workspaceDirectory } = usePanel();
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
        const rollback = pendingRollback(id);
        if (rollback) {
          await rollback;
          if (cancelled) return;
        }
        const cacheAtRequest = getSessionCache(id);
        const [sessionRes, msgRes] = await Promise.all([
          fetch(`/api/chat/sessions/${id}`).then(requireHistoryResponse<{ session: ChatSession }>),
          fetch(`/api/chat/sessions/${id}/messages?limit=${MESSAGE_PAGE_SIZE}`).then(requireHistoryResponse<MessagesResponse>),
        ]);
        if (cancelled) return;
        if (sessionRes?.session?.id !== id || !Array.isArray(msgRes.messages)) {
          throw new SessionHistoryLoadError('legacy.historyFailed');
        }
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

        setError(null);

        let sessionInfo: CachedSessionInfo | null = null;

        if (sessionRes?.session) {
          const s = sessionRes.session as ChatSession;
          setSessionInfoLoaded(true);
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

  const historyFallback = error ? (
      <div className="flex h-full w-full items-center justify-center">
        <div className="text-center space-y-2">
          <p role="alert" className="text-destructive font-medium">{t(error)}</p>
          <Button variant="outline" disabled={repairing} onClick={() => { setError(null); setLoading(true); setReload(value => value + 1); }}>{t('legacy.retry')}</Button>
          {error==='legacy.importRequired' && <Button variant="outline" disabled={repairing} onClick={() => void rebuildSnapshot()}>{t('legacy.rebuild')}</Button>}
          {repairFailed && <p role="alert" className="text-sm text-destructive">{t('legacy.rebuildFailed')}</p>}
          <AppLink href="/chat" className="text-sm text-muted-foreground hover:underline">
            {t('legacy.newChat')}
          </AppLink>
        </div>
      </div>
  ) : loading || !sessionInfoLoaded ? (
    <div className="flex h-full w-full items-center justify-center" role="status" aria-label={t('common.loading')}>
      <SpinnerGap size={32} className="animate-spin text-muted-foreground" />
    </div>
  ) : undefined;

  return (
    <div className="contents">
      <div className="col-start-1 row-start-1 min-w-0">
        <LegacyArchivePanel
          key={id}
          sessionId={id}
          enabled={!loading}
          renderHeader={trigger => sessionInfoLoaded && panelSessionId === id
            ? <ChatToolbar>{trigger}</ChatToolbar>
            : <div data-chat-toolbar className="flex h-11 shrink-0 items-center gap-2 bg-background pl-2 pr-[var(--workspace-controls-width,2.5rem)]"
                style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
                <div style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>{trigger}</div>
              </div>}
        />
      </div>
      <div className="col-start-1 row-start-2 flex min-h-0 min-w-[320px] flex-col overflow-hidden">
        <ChatView
          key={id}
          sessionId={id}
          initialMessages={messages}
          messagesVersion={messagesVersion}
          initialHasMore={hasMore}
          initialNextCursor={nextCursor}
          modelName={sessionModel}
          modelSelectionId={sessionModelSelectionId}
          modelDisplayName={sessionModelDisplayName}
          initialEffort={sessionEffort}
          providerId={sessionProviderId}
          initialPermissionProfile={sessionPermissionProfile}
          agentId={sessionAgentId}
          isUserBound={isUserBound}
          historyReady={!loading && sessionInfoLoaded && !error}
          historyFallback={historyFallback}
          onHistoryRefreshFailed={() => setError('legacy.historyFailed')}
        />
      </div>
    </div>
  );
}
