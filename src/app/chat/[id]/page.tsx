'use client';

import { useEffect, useState, use, Suspense, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import type { Message, MessagesResponse, ChatSession } from '@/types';
import { ChatView } from '@/components/chat/ChatView';
import { ChatToolbar } from '@/components/chat/ChatToolbar';
import { ChatFilePanel } from '@/components/chat/ChatFilePanel';
import { SessionTodoPanel } from '@/components/chat/SessionTodoPanel';
import { FileTree } from '@/components/project/FileTree';
import { PreviewPanel } from '@/components/layout/panels/PreviewPanel';
import { SpinnerGap } from "@/components/ui/icon";
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { showToast } from '@/hooks/useToast';
import { cn } from '@/lib/utils';

interface ChatSessionPageProps {
  params: Promise<{ id: string }>;
}

const CONVERSATION_MIN_WIDTH = 320;
const PREVIEW_MIN_WIDTH = 280;

export default function ChatSessionPage({ params }: ChatSessionPageProps) {
  const { id } = use(params);
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sessionModel, setSessionModel] = useState<string>('');
  const [sessionProviderId, setSessionProviderId] = useState<string>('');
  const [sessionInfoLoaded, setSessionInfoLoaded] = useState(false);
  const [sessionPermissionProfile, setSessionPermissionProfile] = useState<'default' | 'relaxed' | 'full_access'>('default');
  const [sessionAgentId, setSessionAgentId] = useState<string | undefined>(undefined);
  const [isUserBound, setIsUserBound] = useState<boolean>(false);
  const { setWorkingDirectory, setWorkspaceDirectory, setExtraDirectories, setSessionId, setSessionTitle: setPanelSessionTitle, setIsUserBound: setPanelIsUserBound, fileTreeOpen, previewOpen, previewFile, setPreviewOpen, setPreviewFile, setMaxPreviewWidth, fileTreeOverlayVisible, setFileTreeOverlayVisible, fileTreeOverlayLocked, setFileTreeOverlayLocked, workingDirectory, workspaceDirectory, resolveBaseDir } = usePanel();
  const { t } = useTranslation();

  const [fileTreeCurrentWidth, setFileTreeCurrentWidth] = useState(() => {
    try { return parseInt(localStorage.getItem("yione:file-tree-width") || "240", 10); } catch { return 240; }
  });

  useEffect(() => {
    const handler = () => {
      try { setFileTreeCurrentWidth(parseInt(localStorage.getItem("yione:file-tree-width") || "240", 10)); } catch {}
    };
    window.addEventListener("file-tree-resized", handler);
    return () => window.removeEventListener("file-tree-resized", handler);
  }, []);

  const [fileTreeOverlayFading, setFileTreeOverlayFading] = useState(false);
  const overlayShownRef = useRef(false);
  if (fileTreeOverlayVisible) overlayShownRef.current = true;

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
      setPreviewOpen(false);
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
      setPreviewOpen(false);
    } else {
      setPreviewFile(path);
      setPreviewOpen(true);
    }
    setFileTreeOverlayVisible(false);
  }, [previewFile, setPreviewFile, setPreviewOpen, maxPreviewWidth, t, setFileTreeOverlayVisible]);

  const handleOverlayFileAdd = useCallback((path: string) => {
    window.dispatchEvent(new CustomEvent('attach-file-to-chat', { detail: { path, baseDir: resolveBaseDir(path) } }));
  }, [resolveBaseDir]);

  // Load session info and set working directory
  useEffect(() => {
    let cancelled = false;
    // Clear stale state immediately so ChatView doesn't inherit previous session's values
    setWorkingDirectory('');
    setWorkspaceDirectory('');
    setExtraDirectories([]);
    setSessionModel('');
    setSessionProviderId('');
    setSessionInfoLoaded(false);
    setIsUserBound(false);
    setPanelIsUserBound(false);

    async function loadSession() {
      try {
        const res = await fetch(`/api/chat/sessions/${id}`);
        if (cancelled) return;
        if (res.ok) {
          const data: { session: ChatSession } = await res.json();
          if (cancelled) return;
          // Set workspace directory (always exists, auto-created)
          if (data.session.workspace_directory) {
            setWorkspaceDirectory(data.session.workspace_directory);
          }
          // Set user-bound working directory if exists
          if (data.session.working_directory) {
            setWorkingDirectory(data.session.working_directory);
            localStorage.setItem("yione:last-working-directory", data.session.working_directory);
          }
          // Set user bound status
          const userBound = data.session.is_user_bound || false;
          setIsUserBound(userBound);
          setPanelIsUserBound(userBound);
          window.dispatchEvent(new Event('refresh-file-tree'));
          setSessionId(id);
          const title = data.session.title || t('chat.newConversation');
          setPanelSessionTitle(title);
          setSessionModel(data.session.model || '');
          setSessionProviderId(data.session.provider_id || '');
          setSessionPermissionProfile(data.session.permission_profile || 'default');
          setSessionAgentId(data.session.agent_id || undefined);
          setExtraDirectories(data.session.extra_directories || []);
        }
      } catch {
        // Session info load failed - panel will still work without directory
      } finally {
        if (!cancelled) setSessionInfoLoaded(true);
      }
    }

    loadSession();
    return () => { cancelled = true; };
  }, [id, setWorkingDirectory, setWorkspaceDirectory, setExtraDirectories, setSessionId, setPanelSessionTitle, setPanelIsUserBound, t]);

  useEffect(() => {
    // Reset state when switching sessions
    setLoading(true);
    setError(null);
    setMessages([]);
    setHasMore(false);

    let cancelled = false;

    async function loadMessages() {
      try {
        const res = await fetch(`/api/chat/sessions/${id}/messages?limit=50`);
        if (cancelled) return;
        if (!res.ok) {
          if (res.status === 404) {
            const sessionRes = await fetch(`/api/chat/sessions/${id}`);
            if (cancelled) return;
            if (!sessionRes.ok) {
              setError('Session not found');
              return;
            }
            return;
          }
          throw new Error('Failed to load messages');
        }
        const data: MessagesResponse = await res.json();
        if (cancelled) return;
        setMessages(data.messages);
        setHasMore(data.hasMore ?? false);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load messages');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadMessages();

    return () => { cancelled = true; };
  }, [id]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center space-y-2">
          <p className="text-destructive font-medium">{error}</p>
          <Link href="/chat" className="text-sm text-muted-foreground hover:underline">
            Start a new chat
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col rounded-xl overflow-hidden border border-border/30 bg-background">
      <ChatToolbar />
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className="flex flex-1 flex-col min-w-[320px]">
          <Suspense fallback={<div className="flex h-full items-center justify-center"><SpinnerGap size={32} className="animate-spin text-muted-foreground" /></div>}>
            {loading || !sessionInfoLoaded ? (
              <div className="flex h-full items-center justify-center">
                <SpinnerGap size={32} className="animate-spin text-muted-foreground" />
              </div>
            ) : (
              <ChatView key={id} sessionId={id} initialMessages={messages} initialHasMore={hasMore} modelName={sessionModel} providerId={sessionProviderId} initialPermissionProfile={sessionPermissionProfile} agentId={sessionAgentId} isUserBound={isUserBound} />
            )}
          </Suspense>
        </div>
        <PreviewPanel open={previewOpen && !!previewFile} maxWidth={maxPreviewWidth} />
        <ChatFilePanel open={fileTreeOpen} />
      </div>
      {(!fileTreeOpen || fileTreeOverlayVisible) && (
          <div
            className={cn(
              "fixed top-0 right-0 h-screen flex overflow-hidden rounded-l-lg",
              "transition-[width,opacity] duration-200",
              "shadow-xl border-l border-border/30",
              "z-40 pointer-events-auto bg-background",
            )}
            style={{
              width: fileTreeOverlayFading || (fileTreeOverlayVisible && !fileTreeOverlayLocked) ? fileTreeCurrentWidth : 0,
              opacity: fileTreeOverlayVisible && !fileTreeOverlayLocked && !fileTreeOverlayFading ? 1 : 0,
            }}
          >
            <div className="flex h-full flex-1 flex-col bg-background overflow-hidden">
              <div className="h-11 shrink-0" />
              <div className="flex-1 min-h-0">
              {overlayShownRef.current && (
                <FileTree
                  workingDirectory={workingDirectory}
                  workspaceDirectory={workspaceDirectory}
                  onFileSelect={handleOverlayFileSelect}
                  onFileAdd={handleOverlayFileAdd}
                />
              )}
              </div>
              <SessionTodoPanel />
            </div>
          </div>
      )}
    </div>
  );
}
