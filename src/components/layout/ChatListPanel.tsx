"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import {
  MagnifyingGlass,
  Plus,
  FolderOpen,
} from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { usePanel } from "@/hooks/usePanel";
import { useSplit } from "@/hooks/useSplit";
import { useTranslation } from "@/hooks/useTranslation";
import { useNativeFolderPicker } from "@/hooks/useNativeFolderPicker";
import { showToast } from '@/hooks/useToast';
import { SessionListItem, SplitGroupSection } from "./SessionListItem";
import { ProjectGroupHeader } from "./ProjectGroupHeader";
import { FolderPicker } from "@/components/chat/FolderPicker";
import {
  formatRelativeTime,
  groupSessionsByProject,
  loadCollapsedProjects,
  saveCollapsedProjects,
  COLLAPSED_INITIALIZED_KEY,
} from "./chat-list-utils";
import { cn } from "@/lib/utils";
import type { ChatSession } from "@/types";

async function resolveDefaultModel(): Promise<{ model: string; provider_id: string }> {
  const fallback = {
    model: localStorage.getItem('yione:last-model') || '',
    provider_id: localStorage.getItem('yione:last-provider-id') || '',
  };

  try {
    const [modelsRes, globalRes] = await Promise.all([
      fetch('/api/providers/models'),
      fetch('/api/providers/options?providerId=__global__'),
    ]);

    const modelsData = modelsRes.ok ? await modelsRes.json() : null;
    const globalData = globalRes.ok ? await globalRes.json() : null;

    if (!modelsData?.groups || modelsData.groups.length === 0) return fallback;

    const groups = modelsData.groups as Array<{ provider_id: string; models: Array<{ value: string }> }>;
    const globalDefaultModel = globalData?.options?.default_model || '';
    const globalDefaultProvider = globalData?.options?.default_model_provider || '';

    if (globalDefaultModel && globalDefaultProvider) {
      const targetGroup = groups.find(g => g.provider_id === globalDefaultProvider);
      if (targetGroup?.models.some(m => m.value === globalDefaultModel)) {
        return { model: globalDefaultModel, provider_id: globalDefaultProvider };
      }
    }

    if (globalDefaultProvider && !globalDefaultModel) {
      const targetGroup = groups.find(g => g.provider_id === globalDefaultProvider);
      if (targetGroup?.models?.length) {
        return { model: targetGroup.models[0].value, provider_id: globalDefaultProvider };
      }
    }

    const savedProvider = localStorage.getItem('yione:last-provider-id') || '';
    const savedModel = localStorage.getItem('yione:last-model') || '';
    const validProvider = groups.find(g => g.provider_id === savedProvider);
    const resolvedGroup = validProvider || groups[0];
    const resolvedPid = resolvedGroup?.provider_id || '';

    let model = savedModel;
    if (resolvedGroup?.models?.length > 0) {
      if (!savedModel || !resolvedGroup.models.some(m => m.value === savedModel)) {
        model = resolvedGroup.models[0].value;
      }
    }

    return { model, provider_id: resolvedPid };
  } catch {
    return fallback;
  }
}

interface ChatListPanelProps {
  open: boolean;
  width?: number;
  isFloating?: boolean;
  onSessionSelected?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}

export function ChatListPanel({ open, width, isFloating, onSessionSelected, onMouseEnter, onMouseLeave }: ChatListPanelProps) {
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
    let result = sessions;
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
  }, [sessions, searchQuery, isSplitActive, splitSessionIds]);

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
        keepAbsolute && "absolute left-full top-0 z-50 shadow-lg rounded-r-lg"
      )}
      style={{ width: open ? (width ?? 240) : 0 }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="flex flex-1 min-h-0 flex-col transition-opacity duration-200" style={{ opacity: contentOpacity }}>
          <div className="flex h-12 shrink-0 items-center justify-between px-3 mt-5">
          </div>

          {/* New Chat + New Project */}
          <div className="flex items-center gap-2 px-3 pb-2">
            <Button
              variant="outline"
              size="sm"
              className="flex-1 justify-center gap-1.5 h-8 text-xs"
              disabled={creatingChat}
              onClick={handleNewChat}
            >
              <Plus size={14} />
              {t('chatList.newConversation')}
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="icon-sm"
                  className="h-8 w-8 shrink-0"
                  onClick={() => openFolderPicker()}
                >
                  <FolderOpen size={14} />
                  <span className="sr-only">{t('chatList.addProjectFolder')}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('chatList.addProjectFolder')}</TooltipContent>
            </Tooltip>
          </div>

          {/* Search */}
          <div className="px-3 pb-2">
            <div className="relative">
              <MagnifyingGlass
                size={12}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                placeholder={t('chatList.searchSessions')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-8 pl-7 text-xs"
              />
            </div>
          </div>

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

          <AlertDialog open={!!deleteConfirmSessionId} onOpenChange={(open) => !open && setDeleteConfirmSessionId(null)}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t('common.deleteConfirmTitle')}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t('common.deleteConfirmDesc')}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={!!deletingSession}>{t('common.cancel')}</AlertDialogCancel>
                <AlertDialogAction
                  className="bg-destructive text-white hover:bg-destructive/90"
                  onClick={confirmDeleteSession}
                  disabled={!!deletingSession}
                >
                  {t('common.delete')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
    </aside>
  );
}
