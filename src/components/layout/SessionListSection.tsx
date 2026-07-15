"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { usePanel, useStreaming } from "@/hooks/usePanel";
import { useTranslation } from "@/hooks/useTranslation";
import { ArrowsInSimple, CaretDown } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { clearQueue } from "@/lib/message-queue";
import { SessionListItem } from "./SessionListItem";
import { ProjectGroupHeader } from "./ProjectGroupHeader";
import { FolderPicker } from "@/components/chat/FolderPicker";
import { ChatListHeader } from "./ChatListHeader";
import {
  formatRelativeTime,
  groupSessionsByProject,
  loadCollapsedProjects,
  saveCollapsedProjects,
  COLLAPSED_INITIALIZED_KEY,
  updateSessionTitleInList,
} from "./chat-list-utils";
import { resolveDefaultModel } from "./resolve-default-model";
import type { ChatSession } from "@/types";

interface SessionListSectionProps {
  onSessionSelected?: () => void;
}

export function SessionListSection({ onSessionSelected }: SessionListSectionProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { streamingSessionId, pendingApprovalSessionId } = usePanel();
  const { activeStreamingSessions, pendingApprovalSessionIds, completedSessions, markSessionRead } = useStreaming();
  const { t } = useTranslation();

  const sectionArrowClass = (collapsed: boolean) =>
    cn(
      "shrink-0 text-muted-foreground transition-transform duration-200",
      collapsed ? "opacity-0 group-hover:opacity-100 -rotate-90" : "opacity-0 group-hover:opacity-100",
    );
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [deletingSession, setDeletingSession] = useState<string | null>(null);
  const [deleteConfirmSessionId, setDeleteConfirmSessionId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(
    () => loadCollapsedProjects()
  );
  const [hoveredFolder, setHoveredFolder] = useState<string | null>(null);
  const lastAutoExpandedPathRef = useRef<string | null>(null);
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());
  const [collapseSessionList, setCollapseSessionList] = useState(false);

  const [sectionCollapsed, setSectionCollapsed] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') return {};
    try {
      const saved = localStorage.getItem('zerone:section-collapsed');
      return saved ? JSON.parse(saved) : {};
    } catch { return {}; }
  });

  const toggleSection = useCallback((key: string) => {
    setSectionCollapsed(prev => {
      const next = { ...prev, [key]: !prev[key] };
      localStorage.setItem('zerone:section-collapsed', JSON.stringify(next));
      return next;
    });
  }, []);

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
  }, []);

  useEffect(() => {
    setExpandedProjects(new Set());
  }, [pathname]);

  const handleFolderSelect = useCallback(async (path: string) => {
    try {
      const { model, provider_id } = await resolveDefaultModel();
      const res = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ working_directory: path, model, provider_id, agent_id: 'general' }),
      });
      if (res.ok) {
        const data = await res.json();
        window.dispatchEvent(new CustomEvent("session-created", { detail: { workingDirectory: path } }));
        router.push(`/chat/${data.session.id}`);
      }
    } catch {
    }
  }, [router]);

  const toggleProject = useCallback((wd: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(wd)) next.delete(wd);
      else next.add(wd);
      saveCollapsedProjects(next);
      return next;
    });
  }, []);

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
      saveCollapsedProjects(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const match = pathname.match(/^\/chat\/([^/]+)$/);
    if (!match) return;
    if (lastAutoExpandedPathRef.current === pathname) return;
    const sessionId = match[1];
    const session = sessions.find(s => s.id === sessionId);
    if (!session) return;
    lastAutoExpandedPathRef.current = pathname;
    expandProject(session.working_directory || "__no_project");
  }, [pathname, sessions, expandProject]);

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

  useEffect(() => {
    const interval = setInterval(() => {
      fetchSessions();
    }, 5000);
    return () => {
      clearInterval(interval);
      abortRef.current?.abort();
    };
  }, [fetchSessions]);

  const handleDeleteSession = (e: React.MouseEvent, sessionId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDeleteConfirmSessionId(sessionId);
  };

  const confirmDeleteSession = async (sessionId: string) => {
    setDeleteConfirmSessionId(null);
    setDeletingSession(sessionId);
    try {
      const res = await fetch(`/api/chat/sessions/${sessionId}`, {
        method: "DELETE",
      });
      if (res.ok) {
        const deletedSession = sessions.find(s => s.id === sessionId);
        const wd = deletedSession?.working_directory || "__no_project";
        const remaining = sessions.filter(s => s.id !== sessionId);
        const siblings = remaining.filter(
          s => (s.working_directory || "__no_project") === wd
        ).sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
        setSessions(remaining);
        if (pathname === `/chat/${sessionId}`) {
          if (siblings[0]) {
            router.push(`/chat/${siblings[0].id}`);
          } else {
            router.push("/chat");
          }
        }
        window.dispatchEvent(new CustomEvent('session-deleted', { detail: { sessionId } }));
        clearQueue(sessionId);
      }
    } catch {
    } finally {
      setDeletingSession(null);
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

  const cancelDeleteSession = () => {
    setDeleteConfirmSessionId(null);
  };

  const handleCreateSessionInProject = async (
    e: React.MouseEvent,
    workingDirectory: string
  ) => {
    e.stopPropagation();
    try {
      const { model, provider_id } = await resolveDefaultModel();
      const res = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ working_directory: workingDirectory, model, provider_id, agent_id: 'general' }),
      });
      if (res.ok) {
        const data = await res.json();
        window.dispatchEvent(new CustomEvent("session-created", { detail: { workingDirectory } }));
        router.push(`/chat/${data.session.id}`);
      }
    } catch {
    }
  };

  const isSearching = searchQuery.length > 0;

  const filteredSessions = useMemo(() => {
    let result = sessions;
    if (searchQuery) {
      result = result.filter(
        (s) =>
          s.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
          (s.project_name &&
            s.project_name.toLowerCase().includes(searchQuery.toLowerCase()))
      );
    }
    return result;
  }, [sessions, searchQuery]);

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
      saveCollapsedProjects(next);
      return next;
    });
  }, [realProjectGroups]);

  useEffect(() => {
    if (realProjectGroups.length <= 1) return;
    if (localStorage.getItem(COLLAPSED_INITIALIZED_KEY)) return;
    const toCollapse = new Set(
      realProjectGroups.slice(1).map((g) => g.workingDirectory)
    );
    setCollapsedProjects(toCollapse);
    saveCollapsedProjects(toCollapse);
    localStorage.setItem(COLLAPSED_INITIALIZED_KEY, "1");
  }, [realProjectGroups]);

  const handleSessionNavigate = () => {
    onSessionSelected?.();
  };

  const renderItem = (session: ChatSession) => {
    const isActive = pathname === `/chat/${session.id}`;
    return (
      <SessionListItem
        key={session.id}
        session={session}
        isActive={isActive}
        isDeleting={deletingSession === session.id}
        isSessionStreaming={activeStreamingSessions.has(session.id) || streamingSessionId === session.id}
        needsApproval={pendingApprovalSessionIds.has(session.id) || pendingApprovalSessionId === session.id}
        hasCompletedResponse={completedSessions.has(session.id)}
        showDeleteConfirm={deleteConfirmSessionId === session.id}
        formatRelativeTime={formatRelativeTime}
        t={t}
        onDelete={handleDeleteSession}
        onConfirmDelete={confirmDeleteSession}
        onCancelDelete={cancelDeleteSession}
        onTogglePin={handleTogglePin}
        onNavigate={() => {
          markSessionRead(session.id);
          handleSessionNavigate();
        }}
      />
    );
  };

  return (
    <>
        <ChatListHeader
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          t={t}
        />

      <ScrollArea className="flex-1 min-h-0 pl-2 pr-3">
        <div className="flex flex-col pb-3">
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
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="h-5 w-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground hover:bg-transparent opacity-0 transition-opacity group-hover:opacity-100"
                      onClick={(e) => { e.stopPropagation(); collapseAllProjects(); }}
                    >
                      <ArrowsInSimple size={13} className="size-[13px]" />
                    </Button>
                  </div>
                )}
              </div>

              {!sectionCollapsed.projects && (
                <>
                  {filteredSessions.length === 0 ? (
                    <p className="px-2.5 py-3 text-[11px] text-muted-foreground">
                      {searchQuery ? "No matching threads" : t('chatList.noSessions')}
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
