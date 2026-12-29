"use client";

import { usePathname } from "next/navigation";
import { useAppRouter } from '@/hooks/useAppRouter';
import { useScopedNavigationRequest } from '@/hooks/useScopedNavigationRequest';
import {
  useScopedAsyncRequest,
  type ScopedAsyncRequest,
} from '@/hooks/useScopedAsyncRequest';
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { usePanel, useStreaming } from "@/hooks/usePanel";
import { useTranslation } from "@/hooks/useTranslation";
import { ArrowsInSimple, CaretDown } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { clearQueue } from "@/lib/message-queue";
import { notifySessionArchived } from "@/lib/session-list-events";
import { subscribeSessionSummaries } from "@/lib/session-stream-store";
import { observeSessionSummaries } from "@/lib/live-stream/browser-runtime";
import { SessionListItem } from "./SessionListItem";
import { ProjectGroupHeader } from "./ProjectGroupHeader";
import { FolderPicker } from "@/components/chat/FolderPicker";
import { ChatListHeader } from "./ChatListHeader";
import {
  formatRelativeTime,
  groupSessionsByProject,
  getArchiveDestination,
  updateSessionTitleInList,
} from "./chat-list-utils";
import { resolveDefaultModel } from "./resolve-default-model";
import { useLastConversationConfig } from "@/hooks/useLastConversationConfig";
import { loadLastConversationConfig } from "@/lib/last-conversation-config-client";
import { buildProjectSessionRequest } from "@/lib/project-session-config";
import type { ChatSession } from "@/types";
import { useSidebarNavigation } from './use-sidebar-navigation';

interface SessionListSectionProps {
  onSessionSelected?: () => void;
}

export function SessionListSection({ onSessionSelected }: SessionListSectionProps) {
  const pathname = usePathname();
  const router = useAppRouter();
  const startAsyncRequest = useScopedAsyncRequest(pathname);
  const startNavigationRequest = useScopedNavigationRequest(pathname);
  const reduceMotion = useReducedMotion();
  const { streamingSessionId, pendingApprovalSessionId } = usePanel();
  const {
    activeStreamingSessions,
    pendingApprovalSessionIds,
    pendingQuestionSessionIds,
    completedSessions,
    markSessionRead,
  } = useStreaming();
  const { t } = useTranslation();
  const {
    config: lastConfig,
    loaded: lastConfigLoaded,
    update: updateLastConfig,
  } = useLastConversationConfig();

  const sectionArrowClass = (collapsed: boolean) =>
    cn(
      "shrink-0 text-muted-foreground transition-transform duration-200",
      collapsed ? "opacity-0 group-hover:opacity-100 -rotate-90" : "opacity-0 group-hover:opacity-100",
    );
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const sessionOrder = useMemo(() => sessions.map(session => session.id).join('\0'), [sessions]);
  const [archivingRequest, setArchivingRequest] = useState<{
    sessionId: string;
    request: ScopedAsyncRequest;
  } | null>(null);
  const archivingRequestRef = useRef<ScopedAsyncRequest | null>(null);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const { collapsedProjects, setCollapsedProjects, expandedProjects, setExpandedProjects,
    sectionCollapsed, setSectionCollapsed, navigationReady } = useSidebarNavigation();
  const [hoveredFolder, setHoveredFolder] = useState<string | null>(null);
  const lastAutoExpandedPathRef = useRef<string | null>(null);
  const [collapseSessionList, setCollapseSessionList] = useState(false);
  const [, setRelativeTimeVersion] = useState(0);

  const toggleSection = useCallback((key: string) => {
    setSectionCollapsed(prev => {
      const next = { ...prev, [key]: !prev[key] };
      return next;
    });
  }, [setSectionCollapsed]);

  const SESSION_COLLAPSE_THRESHOLD = collapseSessionList ? 5 : Infinity;

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch("/api/settings/app");
        if (res.ok) {
          const data = await res.json();
          setCollapseSessionList((data.settings || {}).collapse_session_list === "true");
        }
      } catch {}
    };
    load();
    const handler = () => load();
    window.addEventListener("app-settings-changed", handler);
    return () => window.removeEventListener("app-settings-changed", handler);
  }, []);

  const toggleExpanded = useCallback((wd: string) => {
    setExpandedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(wd)) next.delete(wd);
      else next.add(wd);
      return next;
    });
  }, [setExpandedProjects]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;

    const scheduleRefresh = () => {
      const delay = 60_000 - (Date.now() % 60_000);
      timer = setTimeout(() => {
        setRelativeTimeVersion((version) => version + 1);
        scheduleRefresh();
      }, delay);
    };

    scheduleRefresh();
    return () => clearTimeout(timer);
  }, []);

  const createSessionInProject = useCallback(async (path: string) => {
    const navigationRequest = startNavigationRequest({ operation: 'push', pathPrefix: '/chat/' });
    if (!navigationRequest) return;
    try {
      const recentConfig = lastConfig ?? (
        lastConfigLoaded ? undefined : await loadLastConversationConfig()
      );
      if (!navigationRequest.isActive()) return;
      const fallback = recentConfig
        ? {
            agentId: 'general',
            providerId: '',
            modelSelectionId: '',
            model: '',
          }
        : await resolveDefaultModel().then(({ model, provider_id, model_selection_id }) => ({
            agentId: 'general',
            providerId: provider_id,
            modelSelectionId: model_selection_id,
            model,
          }));
      if (!navigationRequest.isActive()) return;
      const payload = buildProjectSessionRequest({
        workingDirectory: path,
        lastConfig: recentConfig,
        fallback,
      });
      const res = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: navigationRequest.signal,
      });
      if (!navigationRequest.isActive()) return;
      if (res.ok) {
        const data = await res.json();
        if (!navigationRequest.isActive()) return;
        updateLastConfig({
          agentId: payload.agent_id,
          providerId: payload.provider_id,
          modelSelectionId: payload.model_selection_id,
          model: payload.model,
          effort: payload.effort || undefined,
          permissionProfile: payload.permission_profile,
        });
        window.dispatchEvent(new CustomEvent("session-created", { detail: { workingDirectory: path } }));
        router.push(`/chat/${data.session.id}`, { approval: navigationRequest.approval });
      }
    } catch {
    } finally {
      navigationRequest.dispose();
    }
  }, [lastConfig, lastConfigLoaded, router, startNavigationRequest, updateLastConfig]);

  const handleFolderSelect = useCallback(async (path: string) => {
    await createSessionInProject(path);
  }, [createSessionInProject]);

  const toggleProject = useCallback((wd: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(wd)) next.delete(wd);
      else next.add(wd);
      return next;
    });
  }, [setCollapsedProjects]);

  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchSessions = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/chat/sessions", { signal: controller.signal });
      if (res.ok) {
        const data = await res.json();
        setSessions(prev => {
          const next = data.sessions || [];
          if (prev.length === next.length &&
              prev.every((s, i) => s.id === next[i].id && s.updated_at === next[i].updated_at)) {
            return prev;
          }
          return next;
        });
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
    }
  }, []);

  const debouncedFetchSessions = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      fetchSessions();
    }, 300);
  }, [fetchSessions]);

  useEffect(() => {
    fetchSessions();
    return () => {
      abortRef.current?.abort();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [fetchSessions]);

  const expandProject = useCallback((wd: string) => {
    setCollapsedProjects((prev) => {
      if (!prev.has(wd)) return prev;
      const next = new Set(prev);
      next.delete(wd);
      return next;
    });
  }, [setCollapsedProjects]);

  useEffect(() => {
    if (!navigationReady) return;
    const match = pathname.match(/^\/chat\/([^/]+)$/);
    if (!match) return;
    if (lastAutoExpandedPathRef.current === pathname) return;
    const sessionId = match[1];
    const session = sessions.find(s => s.id === sessionId);
    if (!session) return;
    lastAutoExpandedPathRef.current = pathname;
    expandProject(session.working_directory || "__no_project");
    const section = session.pinned ? 'pinned' : session.working_directory ? 'projects' : 'chats';
    setSectionCollapsed(prev => prev[section] ? { ...prev, [section]: false } : prev);
  }, [pathname, sessions, expandProject, navigationReady, setSectionCollapsed]);

  useEffect(() => {
    const handleCreated = (e: Event) => {
      const wd = (e as CustomEvent).detail?.workingDirectory;
      if (wd) expandProject(wd);
      fetchSessions();
    };
    const handleUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; title?: string }>).detail;
      if (detail?.id && typeof detail.title === 'string') {
        setSessions((prev) => updateSessionTitleInList(prev, detail.id!, detail.title!));
      }
      debouncedFetchSessions();
    };
    window.addEventListener("session-created", handleCreated);
    window.addEventListener("session-updated", handleUpdated);
    return () => {
      window.removeEventListener("session-created", handleCreated);
      window.removeEventListener("session-updated", handleUpdated);
    };
  }, [fetchSessions, debouncedFetchSessions, expandProject]);

  // Subscribe background list sessions on the control channel only (no data/content streams).
  useEffect(() => {
    if (!sessionOrder) return;
    return observeSessionSummaries(sessionOrder.split('\0'));
  }, [sessionOrder]);

  // Refresh on stream state transitions, including background completion,
  // without polling once for every streamed token.
  useEffect(() => subscribeSessionSummaries(debouncedFetchSessions), [debouncedFetchSessions]);

  useEffect(() => {
    const interval = setInterval(() => {
      fetchSessions();
    }, 5000);
    return () => {
      clearInterval(interval);
      abortRef.current?.abort();
    };
  }, [fetchSessions]);

  const handleArchiveSession = async (e: React.MouseEvent, sessionId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const activeRequest = archivingRequestRef.current;
    if (activeRequest?.isActive()) return;
    if (activeRequest) {
      activeRequest.dispose();
      archivingRequestRef.current = null;
      setArchivingRequest(null);
    }
    const destination = pathname === `/chat/${sessionId}`
      ? getArchiveDestination(sessionId, sessions)
      : null;
    const navigationRequest = destination
      ? startNavigationRequest({ operation: 'push', url: destination })
      : null;
    if (destination && !navigationRequest) return;
    const request = navigationRequest ?? startAsyncRequest();
    if (!request) return;
    archivingRequestRef.current = request;
    setArchivingRequest({ sessionId, request });
    try {
      const res = await fetch(`/api/chat/sessions/${sessionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "archived" }),
        signal: request.signal,
      });
      if (!request.isActive()) return;
      if (res.ok) {
        setSessions(current => current.filter(s => s.id !== sessionId));
        if (navigationRequest && destination) {
          router.push(destination, { approval: navigationRequest.approval });
        }
        notifySessionArchived(sessionId);
        clearQueue(sessionId);
      }
    } catch {
    } finally {
      request.dispose();
      if (archivingRequestRef.current === request) {
        archivingRequestRef.current = null;
        setArchivingRequest(null);
      }
    }
  };

  const handleTogglePin = async (sessionId: string, pinned: boolean) => {
    try {
      const res = await fetch(`/api/chat/sessions/${sessionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: !pinned }),
      });
      if (res.ok) {
        setSessions((prev) =>
          prev.map((s) => (s.id === sessionId ? { ...s, pinned: !pinned } : s))
        );
      }
    } catch {}
  };

  const handleCreateSessionInProject = async (
    e: React.MouseEvent,
    workingDirectory: string
  ) => {
    e.stopPropagation();
    await createSessionInProject(workingDirectory);
  };

  const isSearching = false;
  const filteredSessions = sessions;

  const pinnedSessions = useMemo(
    () => filteredSessions.filter((s) => s.pinned),
    [filteredSessions]
  );

  const unpinnedSessions = useMemo(
    () => filteredSessions.filter((s) => !s.pinned),
    [filteredSessions]
  );

  const projectGroups = useMemo(
    () => groupSessionsByProject(unpinnedSessions, t),
    [unpinnedSessions, t]
  );

  const noProjectSessions = useMemo(
    () => projectGroups.find(g => g.workingDirectory === '__no_project')?.sessions ?? [],
    [projectGroups]
  );

  const realProjectGroups = useMemo(
    () => projectGroups.filter(g => g.workingDirectory !== '__no_project'),
    [projectGroups]
  );

  const collapseAllProjects = useCallback(() => {
    setCollapsedProjects(() => {
      const next = new Set(realProjectGroups.map(g => g.workingDirectory));
      return next;
    });
  }, [realProjectGroups, setCollapsedProjects]);

  const handleSessionNavigate = () => {
    onSessionSelected?.();
  };

  const renderItem = (session: ChatSession) => {
    const isActive = pathname === `/chat/${session.id}`;
    return (
      <motion.div
        key={session.id}
        className="min-w-0"
        layout={reduceMotion ? false : "position"}
        layoutDependency={sessionOrder}
        initial={false}
        transition={{ layout: { duration: 0.18, ease: [0.22, 1, 0.36, 1] } }}
      >
        <SessionListItem
          session={session}
          isActive={isActive}
          isArchiving={archivingRequest !== null}
          isSessionStreaming={activeStreamingSessions.has(session.id) || streamingSessionId === session.id}
          needsApproval={pendingApprovalSessionIds.has(session.id) || pendingApprovalSessionId === session.id}
          hasPendingApproval={pendingApprovalSessionIds.has(session.id)}
          hasPendingQuestion={pendingQuestionSessionIds.has(session.id)}
          hasCompletedResponse={completedSessions.has(session.id)}
          formatRelativeTime={formatRelativeTime}
          t={t}
          onArchive={handleArchiveSession}
          onTogglePin={handleTogglePin}
          onNavigate={() => {
            markSessionRead(session.id);
            handleSessionNavigate();
          }}
        />
      </motion.div>
    );
  };

  return (
    <>
        <ChatListHeader
          onOpenSearch={() => window.dispatchEvent(new Event('open-global-session-search'))}
          t={t}
        />

      <ScrollArea layoutScroll className="flex-1 min-h-0 pl-2 pr-3">
        <div className={navigationReady ? 'flex flex-col pb-3' : 'hidden'}>
          {pinnedSessions.length > 0 && (
            <div className="mb-3">
              <div
                className="group flex items-center gap-1 px-2 py-1 cursor-pointer select-none"
                onClick={() => toggleSection('pinned')}
              >
                <span className="text-sm font-medium text-muted-foreground">
                  {t('sessions.pinned')}
                </span>
                <CaretDown size={14} className={sectionArrowClass(sectionCollapsed.pinned)} />
              </div>
              {!sectionCollapsed.pinned && (
                <div className="flex flex-col gap-0.5">
                  {pinnedSessions.map((session) => renderItem(session))}
                </div>
              )}
            </div>
          )}

          {(realProjectGroups.length > 0 || (noProjectSessions.length === 0 && filteredSessions.length === 0)) && (
            <>
              <div
                className="group flex items-center gap-1 px-2 py-1 cursor-pointer select-none"
                onClick={() => toggleSection('projects')}
              >
                <span className="text-sm font-medium text-muted-foreground">
                  {t('chatList.projects')}
                </span>
                <CaretDown size={14} className={sectionArrowClass(sectionCollapsed.projects)} />
                {!sectionCollapsed.projects && (
                  <div className="ml-auto flex items-center gap-1">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className="h-5 w-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground hover:bg-transparent opacity-0 transition-opacity group-hover:opacity-100"
                          onClick={(e) => { e.stopPropagation(); collapseAllProjects(); }}
                          aria-label={t('chatList.collapseAllProjects')}
                        >
                          <ArrowsInSimple size={13} className="size-[13px]" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top">{t('chatList.collapseAllProjects')}</TooltipContent>
                    </Tooltip>
                  </div>
                )}
              </div>

              {!sectionCollapsed.projects && (
                <>
                  {filteredSessions.length === 0 ? (
                    <p className="px-2.5 py-3 text-[11px] text-muted-foreground">
                      {t('chatList.noSessions')}
                    </p>
                  ) : (
                    realProjectGroups.map((group) => {
                      const isCollapsed =
                        !isSearching && collapsedProjects.has(group.workingDirectory);
                      const isFolderHovered =
                        hoveredFolder === group.workingDirectory;

                      return (
                        <div key={group.workingDirectory} className="mt-1 first:mt-0 min-w-0">
                          <ProjectGroupHeader
                            workingDirectory={group.workingDirectory}
                            displayName={group.displayName}
                            isCollapsed={isCollapsed}
                            isFolderHovered={isFolderHovered}
                            onToggle={() => toggleProject(group.workingDirectory)}
                            onMouseEnter={() => setHoveredFolder(group.workingDirectory)}
                            onMouseLeave={() => setHoveredFolder(null)}
                            onCreateSession={(e) => handleCreateSessionInProject(e, group.workingDirectory)}
                          />

                          {!isCollapsed && (
                            <div className="mt-0.5 flex flex-col gap-0.5">
                              {(() => {
                                const hasHiddenActive = group.sessions.some(
                                  (s, i) => i >= SESSION_COLLAPSE_THRESHOLD && pathname === `/chat/${s.id}`
                                );
                                const isExpanded = expandedProjects.has(group.workingDirectory) || hasHiddenActive;
                                const needsTruncate = group.sessions.length > SESSION_COLLAPSE_THRESHOLD && !isExpanded;
                                const visibleSessions = needsTruncate ? group.sessions.slice(0, SESSION_COLLAPSE_THRESHOLD) : group.sessions;

                                return (
                                  <>
                                    {visibleSessions.map((session) => renderItem(session))}
                                    {group.sessions.length > SESSION_COLLAPSE_THRESHOLD && (
                                      <span
                                        className="cursor-pointer pl-[26px] py-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
                                        onClick={() => toggleExpanded(group.workingDirectory)}
                                      >
                                        {needsTruncate ? t('chatList.showMore') : t('chatList.showLess')}
                                      </span>
                                    )}
                                  </>
                                );
                              })()}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </>
              )}
            </>
          )}

          {noProjectSessions.length > 0 && (
            <div className="mt-3">
              <div
                className="group flex items-center gap-1 px-2 py-1 cursor-pointer select-none"
                onClick={() => toggleSection('chats')}
              >
                <span className="text-sm font-medium text-muted-foreground">
                  {t('chatList.chats')}
                </span>
                <CaretDown size={14} className={sectionArrowClass(sectionCollapsed.chats)} />
              </div>
              {!sectionCollapsed.chats && (
                <div className="flex flex-col gap-0.5">
                  {noProjectSessions.map((session) => renderItem(session))}
                </div>
              )}
            </div>
          )}
        </div>
      </ScrollArea>

      <FolderPicker
        open={folderPickerOpen}
        onOpenChange={setFolderPickerOpen}
        onSelect={handleFolderSelect}
      />
    </>
  );
}
