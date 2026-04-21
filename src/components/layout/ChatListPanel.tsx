"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { usePanel } from "@/hooks/usePanel";
import { useSplit } from "@/hooks/useSplit";
import { useTranslation } from "@/hooks/useTranslation";
import { useNativeFolderPicker } from "@/hooks/useNativeFolderPicker";
import { showToast } from '@/hooks/useToast';
import { SessionListItem, SplitGroupSection } from "./SessionListItem";
import { ProjectGroupHeader } from "./ProjectGroupHeader";
import { FolderPicker } from "@/components/chat/FolderPicker";
import { DeleteSessionDialog } from "./DeleteSessionDialog";
import { ChatListHeader } from "./ChatListHeader";
import {
  formatRelativeTime,
  groupSessionsByProject,
  loadCollapsedProjects,
  saveCollapsedProjects,
  COLLAPSED_INITIALIZED_KEY,
} from "./chat-list-utils";
import { resolveDefaultModel } from "./resolve-default-model";
import { cn } from "@/lib/utils";
import type { ChatSession } from "@/types";

interface ChatListPanelProps {
  open: boolean;
  width?: number;
  isFloating?: boolean;
  onSessionSelected?: () => void;
  onHoverEnter?: () => void;
  onHoverLeave?: () => void;
  agentFilter?: string | null;
}

export function ChatListPanel({ open, width, isFloating, onSessionSelected, onHoverEnter, onHoverLeave, agentFilter }: ChatListPanelProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { streamingSessionId, pendingApprovalSessionId, activeStreamingSessions, pendingApprovalSessionIds } = usePanel();
  const { splitSessions, isSplitActive, activeColumnId, addToSplit, removeFromSplit, setActiveColumn, isInSplit } = useSplit();
  const { t } = useTranslation();
  const { isElectron, openNativePicker } = useNativeFolderPicker();
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [hoveredSession, setHoveredSession] = useState<string | null>(null);
  const [deletingSession, setDeletingSession] = useState<string | null>(null);
  const [deleteConfirmSessionId, setDeleteConfirmSessionId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(
    () => loadCollapsedProjects()
  );
  const [hoveredFolder, setHoveredFolder] = useState<string | null>(null);
  const [creatingChat, setCreatingChat] = useState(false);
  const [keepAbsolute, setKeepAbsolute] = useState(false);

  useEffect(() => {
    if (isFloating) {
      setKeepAbsolute(true);
    } else {
      const timer = setTimeout(() => setKeepAbsolute(false), 200);
      return () => clearTimeout(timer);
    }
  }, [isFloating]);

  const [contentOpacity, setContentOpacity] = useState(open ? 1 : 0);
  useEffect(() => {
    const timer = setTimeout(() => setContentOpacity(open ? 1 : 0), 0);
    return () => clearTimeout(timer);
  }, [open]);

  const handleFolderSelect = useCallback(async (path: string) => {
    try {
      const { model, provider_id } = await resolveDefaultModel();
      const res = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ working_directory: path, model, provider_id }),
      });
      if (res.ok) {
        const data = await res.json();
        window.dispatchEvent(new CustomEvent("session-created", { detail: { workingDirectory: path } }));
        router.push(`/chat/${data.session.id}`);
      }
    } catch {
      // Silently fail
    }
  }, [router]);

  const openFolderPicker = useCallback(async (defaultPath?: string) => {
    if (isElectron) {
      const path = await openNativePicker({ defaultPath, title: t('folderPicker.title') });
      if (path) handleFolderSelect(path);
    } else {
      setFolderPickerOpen(true);
    }
  }, [isElectron, openNativePicker, t, handleFolderSelect]);

  const handleNewChat = useCallback(async () => {
    let targetDir: string | null = null;

    try {
      const setupRes = await fetch('/api/setup');
      if (setupRes.ok) {
        const setupData = await setupRes.json();
        if (setupData.defaultProject) {
          targetDir = setupData.defaultProject;
        }
      }
    } catch { /* ignore */ }

    if (!targetDir) {
      openFolderPicker();
      return;
    }

    setCreatingChat(true);
    try {
      const checkRes = await fetch(
        `/api/files/browse?dir=${encodeURIComponent(targetDir)}`
      );
      if (!checkRes.ok) {
        showToast({
          type: 'warning',
          message: t('error.directoryInvalid'),
          action: { label: t('error.selectDirectory'), onClick: () => openFolderPicker() },
        });
        openFolderPicker();
        return;
      }

      const { model, provider_id } = await resolveDefaultModel();
      const res = await fetch("/api/chat/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ working_directory: targetDir, model, provider_id }),
      });
      if (!res.ok) {
        openFolderPicker();
        return;
      }
      const data = await res.json();
      router.push(`/chat/${data.session.id}`);
      window.dispatchEvent(new CustomEvent("session-created", { detail: { workingDirectory: targetDir } }));
    } catch {
      openFolderPicker();
    } finally {
      setCreatingChat(false);
    }
  }, [router, openFolderPicker, t]);

  const toggleProject = useCallback((wd: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(wd)) next.delete(wd);
      else next.add(wd);
      saveCollapsedProjects(next);
      return next;
    });
  }, []);

  // AbortController ref for cancelling in-flight requests
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchSessions = useCallback(async () => {
    // Cancel any in-flight request
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/chat/sessions", { signal: controller.signal });
      if (res.ok) {
        const data = await res.json();
        setSessions(data.sessions || []);
      }
    } catch (e) {
      // Ignore abort errors; log others
      if (e instanceof DOMException && e.name === 'AbortError') return;
    }
  }, []);

  const debouncedFetchSessions = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      fetchSessions();
    }, 300);
  }, [fetchSessions]);

  // Fetch on mount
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

  // Refresh session list when a session is created or updated (debounced)
  // Auto-expand the workspace group when a new session is created
  useEffect(() => {
    const handleCreated = (e: Event) => {
      const wd = (e as CustomEvent).detail?.workingDirectory;
      if (wd) expandProject(wd);
      debouncedFetchSessions();
    };
    const handleUpdated = () => debouncedFetchSessions();
    window.addEventListener("session-created", handleCreated);
    window.addEventListener("session-updated", handleUpdated);
    return () => {
      window.removeEventListener("session-created", handleCreated);
      window.removeEventListener("session-updated", handleUpdated);
    };
  }, [debouncedFetchSessions, expandProject]);

  // Periodic poll to catch sessions created server-side (e.g. bridge)
  useEffect(() => {
    const interval = setInterval(() => {
      fetchSessions();
    }, 5000);
    return () => clearInterval(interval);
  }, [fetchSessions]);

  const handleDeleteSession = (e: React.MouseEvent, sessionId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDeleteConfirmSessionId(sessionId);
  };

  const confirmDeleteSession = async () => {
    const sessionId = deleteConfirmSessionId;
    if (!sessionId) return;
    setDeleteConfirmSessionId(null);
    setDeletingSession(sessionId);
    try {
      const res = await fetch(`/api/chat/sessions/${sessionId}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
        if (isInSplit(sessionId)) {
          removeFromSplit(sessionId);
        }
        if (pathname === `/chat/${sessionId}`) {
          router.push("/chat");
        }
      }
    } catch {
    } finally {
      setDeletingSession(null);
    }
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
        body: JSON.stringify({ working_directory: workingDirectory, model, provider_id }),
      });
      if (res.ok) {
        const data = await res.json();
        window.dispatchEvent(new CustomEvent("session-created", { detail: { workingDirectory } }));
        router.push(`/chat/${data.session.id}`);
      }
    } catch {
      // Silently fail
    }
  };

  const isSearching = searchQuery.length > 0;

  const splitSessionIds = useMemo(
    () => new Set(splitSessions.map((s) => s.sessionId)),
    [splitSessions]
  );

  const filteredSessions = useMemo(() => {
    console.log('ChatListPanel filtering with agentFilter:', agentFilter);
    console.log('Total sessions:', sessions.length, sessions.map(s => ({ id: s.id, title: s.title, agent_id: s.agent_id })));
    let result = sessions;
    if (agentFilter) {
      result = result.filter((s) => s.agent_id === agentFilter);
      console.log('Filtered by agent_id:', result.length);
    } else if (agentFilter === null && agentFilter !== undefined) {
      result = result.filter((s) => !s.agent_id);
      console.log('Filtered by null agent_id:', result.length);
    }
    if (searchQuery) {
      result = result.filter(
        (s) =>
          s.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
          (s.project_name &&
            s.project_name.toLowerCase().includes(searchQuery.toLowerCase()))
      );
    }
    // Exclude sessions in split group (they are shown in the split section)
    if (isSplitActive) {
      result = result.filter((s) => !splitSessionIds.has(s.id));
    }
    return result;
  }, [sessions, searchQuery, isSplitActive, splitSessionIds, agentFilter]);

  const projectGroups = useMemo(
    () => groupSessionsByProject(filteredSessions),
    [filteredSessions]
  );

  // On first use, auto-collapse all project groups except the most recent one
  useEffect(() => {
    if (projectGroups.length <= 1) return;
    if (localStorage.getItem(COLLAPSED_INITIALIZED_KEY)) return;
    const toCollapse = new Set(
      projectGroups.slice(1).map((g) => g.workingDirectory)
    );
    setCollapsedProjects(toCollapse);
    saveCollapsedProjects(toCollapse);
    localStorage.setItem(COLLAPSED_INITIALIZED_KEY, "1");
  }, [projectGroups]);

  const handleSessionNavigate = () => {
    onSessionSelected?.();
  };

  return (
    <aside
      className={cn(
        "flex h-full shrink-0 flex-col overflow-hidden bg-sidebar/80 backdrop-blur-xl transition-[width] duration-200",
        keepAbsolute && "absolute left-full top-10 h-[calc(100%-4rem)] z-50 rounded-r-lg shadow-[0_0_24px_rgba(0,0,0,0.12)]"
      )}
      style={{ width: open ? (width ?? 240) : 0 }}
      onMouseEnter={onHoverEnter}
      onMouseLeave={() => { if (isFloating) onHoverLeave?.(); }}
    >
      <div className="flex flex-1 min-h-0 flex-col transition-opacity duration-200" style={{ opacity: contentOpacity }}>
        <div className="flex shrink-0 items-center justify-between px-3 mt-10">
        </div>

        <ChatListHeader
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          t={t}
        />

        {/* Session list grouped by project */}
        <ScrollArea className="flex-1 min-h-0 px-3">
          <div className="flex flex-col pb-3">
            {/* Section title */}
            <div className="px-2 pt-1 pb-1.5">
              <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground/60">
                {t('chatList.threads')}
              </span>
            </div>

            {/* Split group section */}
            {isSplitActive && (
              <SplitGroupSection
                splitSessions={splitSessions}
                activeColumnId={activeColumnId}
                streamingSessionId={streamingSessionId}
                pendingApprovalSessionId={pendingApprovalSessionId}
                activeStreamingSessions={activeStreamingSessions}
                pendingApprovalSessionIds={pendingApprovalSessionIds}
                t={t}
                setActiveColumn={setActiveColumn}
                removeFromSplit={removeFromSplit}
              />
            )}

            {filteredSessions.length === 0 && (!isSplitActive || splitSessions.length === 0) ? (
              <p className="px-2.5 py-3 text-[11px] text-muted-foreground/60">
                {searchQuery ? "No matching threads" : t('chatList.noSessions')}
              </p>
            ) : agentFilter !== undefined ? (
              // Flat list when filtering by agent (no folder grouping)
              <div className="mt-0.5 flex flex-col gap-0.5">
                {filteredSessions.map((session) => {
                  const isActive = pathname === `/chat/${session.id}`;
                  const canSplit = !isActive && !isInSplit(session.id);

                  return (
                    <SessionListItem
                      key={session.id}
                      session={session}
                      isActive={isActive}
                      isHovered={hoveredSession === session.id}
                      isDeleting={deletingSession === session.id}
                      isSessionStreaming={activeStreamingSessions.has(session.id) || streamingSessionId === session.id}
                      needsApproval={pendingApprovalSessionIds.has(session.id) || pendingApprovalSessionId === session.id}
                      canSplit={canSplit}
                      formatRelativeTime={formatRelativeTime}
                      t={t}
                      onMouseEnter={() => setHoveredSession(session.id)}
                      onMouseLeave={() => setHoveredSession(null)}
                      onDelete={handleDeleteSession}
                      onNavigate={handleSessionNavigate}
                      onAddToSplit={(s) => addToSplit({
                        sessionId: s.id,
                        title: s.title,
                        workingDirectory: s.working_directory || "",
                        projectName: s.project_name || "",
                        mode: s.mode,
                      })}
                    />
                  );
                })}
              </div>
            ) : (
              projectGroups.map((group) => {
                const isCollapsed =
                  !isSearching && collapsedProjects.has(group.workingDirectory);
                const isFolderHovered =
                  hoveredFolder === group.workingDirectory;

                return (
                  <div key={group.workingDirectory || "__no_project"} className="mt-1 first:mt-0">
                    {/* Folder header */}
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

                    {/* Session items */}
                    {!isCollapsed && (
                      <div className="mt-0.5 flex flex-col gap-0.5">
                        {group.sessions.map((session) => {
                          const isActive = pathname === `/chat/${session.id}`;
                          const canSplit = !isActive && !isInSplit(session.id);

                          return (
                            <SessionListItem
                              key={session.id}
                              session={session}
                              isActive={isActive}
                              isHovered={hoveredSession === session.id}
                              isDeleting={deletingSession === session.id}
                              isSessionStreaming={activeStreamingSessions.has(session.id) || streamingSessionId === session.id}
                              needsApproval={pendingApprovalSessionIds.has(session.id) || pendingApprovalSessionId === session.id}
                              canSplit={canSplit}
                              formatRelativeTime={formatRelativeTime}
                              t={t}
                              onMouseEnter={() => setHoveredSession(session.id)}
                              onMouseLeave={() => setHoveredSession(null)}
                              onDelete={handleDeleteSession}
                              onNavigate={handleSessionNavigate}
                              onAddToSplit={(s) => addToSplit({
                                sessionId: s.id,
                                title: s.title,
                                workingDirectory: s.working_directory || "",
                                projectName: s.project_name || "",
                                mode: s.mode,
                              })}
                            />
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </ScrollArea>



        {/* Folder Picker Dialog */}
        <FolderPicker
          open={folderPickerOpen}
          onOpenChange={setFolderPickerOpen}
          onSelect={handleFolderSelect}
        />

        <DeleteSessionDialog
          open={!!deleteConfirmSessionId}
          deleting={!!deletingSession}
          t={t}
          onCancel={() => setDeleteConfirmSessionId(null)}
          onConfirm={confirmDeleteSession}
        />
      </div>
    </aside>
  );
}
