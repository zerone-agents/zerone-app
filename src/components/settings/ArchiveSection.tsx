"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CaretLeft, CaretRight, SpinnerGap, Trash } from "@/components/ui/icon";
import { SettingsCard } from "@/components/patterns/SettingsCard";
import { formatRelativeTime } from "@/components/layout/chat-list-utils";
import { useTranslation } from "@/hooks/useTranslation";
import { notifySessionListChanged, subscribeToSessionArchived } from "@/lib/session-list-events";
import { removeWorkspaceSnapshot, removeWorkspaceSnapshots } from "@/lib/workspace/snapshot";
import { evictRightWorkspaceSession } from "@/hooks/useRightWorkspace";
import type { ChatSession } from "@/types";

const ARCHIVE_PAGE_SIZE = 50;

export function ArchiveSection() {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChatSession | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(new Set());
  const [allArchivedSelected, setAllArchivedSelected] = useState(false);
  const [excludedSessionIds, setExcludedSessionIds] = useState<Set<string>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleteError, setBulkDeleteError] = useState<string | null>(null);
  const loadRequestSequence = useRef(0);

  const loadSessions = useCallback(async (targetPage = page) => {
    const requestSequence = ++loadRequestSequence.current;
    try {
      const query = new URLSearchParams({
        status: 'archived',
        limit: String(ARCHIVE_PAGE_SIZE),
        offset: String((targetPage - 1) * ARCHIVE_PAGE_SIZE),
      });
      const response = await fetch(`/api/chat/sessions?${query.toString()}`);
      if (!response.ok || requestSequence !== loadRequestSequence.current) return;
      const data = await response.json() as { sessions?: ChatSession[]; total?: number };
      if (requestSequence !== loadRequestSequence.current) return;
      const archivedSessions = data.sessions ?? [];
      setSessions(archivedSessions);
      setTotal(data.total ?? archivedSessions.length);
    } finally {
      if (requestSequence === loadRequestSequence.current) {
        setLoading(false);
      }
    }
  }, [page]);

  useEffect(() => {
    loadSessions();
    const unsubscribe = subscribeToSessionArchived(() => {
      setPage(1);
      void loadSessions(1);
    });
    return () => {
      loadRequestSequence.current += 1;
      unsubscribe();
    };
  }, [loadSessions]);

  const totalPages = Math.max(1, Math.ceil(total / ARCHIVE_PAGE_SIZE));

  const restoreSession = async (sessionId: string) => {
    setPendingSessionId(sessionId);
    setBulkDeleteError(null);
    try {
      const response = await fetch(`/api/chat/sessions/${sessionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "active" }),
      });
      if (response.ok) {
        setSessions((current) => current.filter((session) => session.id !== sessionId));
        notifySessionListChanged();
      } else {
        setBulkDeleteError(t("sessions.bulkDeleteError"));
      }
    } catch {
      setBulkDeleteError(t("sessions.bulkDeleteError"));
    } finally {
      setPendingSessionId(null);
    }
  };

  const permanentlyDeleteSession = async () => {
    if (!deleteTarget) return;
    const sessionId = deleteTarget.id;
    setPendingSessionId(sessionId);
    setBulkDeleteError(null);
    try {
      const response = await fetch(`/api/chat/sessions/${sessionId}`, { method: "DELETE" });
      if (response.ok) {
        setSessions((current) => current.filter((session) => session.id !== sessionId));
        removeWorkspaceSnapshot(sessionId);
        evictRightWorkspaceSession(sessionId);
        setDeleteTarget(null);
      } else {
        setBulkDeleteError(t("sessions.bulkDeleteError"));
      }
    } catch {
      setBulkDeleteError(t("sessions.bulkDeleteError"));
    } finally {
      setPendingSessionId(null);
    }
  };

  const cancelSelection = () => {
    setSelectionMode(false);
    setSelectedSessionIds(new Set());
    setAllArchivedSelected(false);
    setExcludedSessionIds(new Set());
    setBulkDeleteError(null);
  };

  const selectedCount = allArchivedSelected ? total - excludedSessionIds.size : selectedSessionIds.size;
  const toggleSelection = (sessionId: string) => {
    if (allArchivedSelected) {
      setExcludedSessionIds((current) => {
        const next = new Set(current);
        if (next.has(sessionId)) next.delete(sessionId);
        else next.add(sessionId);
        return next;
      });
      return;
    }
    setSelectedSessionIds((current) => {
      const next = new Set(current);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  };

  const permanentlyDeleteSelectedSessions = async () => {
    const selectedIds = [...selectedSessionIds];
    if (selectedCount === 0) return;

    setBulkDeleting(true);
    setBulkDeleteError(null);
    try {
      if (allArchivedSelected) {
        const response = await fetch('/api/chat/sessions/bulk-delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ excludeIds: [...excludedSessionIds] }),
        });
        const result = await response.json().catch(() => ({})) as { deletedSessionIds?: unknown };
        const deletedSessionIds = Array.isArray(result.deletedSessionIds)
          ? result.deletedSessionIds.filter((id): id is string => typeof id === 'string')
          : [];
        removeWorkspaceSnapshots(deletedSessionIds);
        for (const sessionId of deletedSessionIds) evictRightWorkspaceSession(sessionId);
        if (!response.ok) throw new Error('Failed to delete archived sessions');
        setPage(1);
        await loadSessions(1);
        cancelSelection();
        return;
      }
      const results = await Promise.all(selectedIds.map(async (id) => {
        try {
          const response = await fetch(`/api/chat/sessions/${id}`, { method: "DELETE" });
          return { id, deleted: response.ok };
        } catch {
          return { id, deleted: false };
        }
      }));
      const deleted = new Set(results.filter((result) => result.deleted).map((result) => result.id));
      removeWorkspaceSnapshots(deleted);
      for (const sessionId of deleted) evictRightWorkspaceSession(sessionId);

      setSessions((current) => current.filter((session) => !deleted.has(session.id)));
      setSelectedSessionIds((current) => new Set([...current].filter((id) => !deleted.has(id))));

      if (deleted.size !== selectedIds.length) {
        setBulkDeleteError(t("sessions.bulkDeleteError"));
      }
    } catch {
      setBulkDeleteError(t("sessions.bulkDeleteError"));
    } finally {
      setBulkDeleting(false);
      setBulkDeleteOpen(false);
    }
  };

  return (
    <div className="space-y-6">
      <SettingsCard>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h3 className="text-sm font-medium">{t("sessions.archiveManagement")}</h3>
            <p className="text-xs text-muted-foreground">{t("sessions.archiveDescription")}</p>
          </div>
          {!loading && sessions.length > 0 && (
            <div className="flex flex-wrap items-center justify-end gap-2">
            {selectionMode ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={bulkDeleting}
                  onClick={() => {
                    setAllArchivedSelected(true);
                    setSelectedSessionIds(new Set());
                    setExcludedSessionIds(new Set());
                  }}
                >
                  {t("sessions.selectAll")}
                </Button>
                <span className="text-sm text-muted-foreground">
                  {t("sessions.selectedCount", { count: selectedCount })}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={bulkDeleting}
                  onClick={cancelSelection}
                >
                  {t("sessions.cancelSelection")}
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={bulkDeleting || selectedCount === 0}
                  onClick={() => setBulkDeleteOpen(true)}
                >
                  {t("sessions.deleteSelected")}
                </Button>
              </>
            ) : (
              <Button variant="outline" size="sm" onClick={() => setSelectionMode(true)}>
                {t("sessions.select")}
              </Button>
            )}
            </div>
          )}
        </div>
        {bulkDeleteError && (
          <p role="alert" className="mb-3 text-sm text-destructive">
            {bulkDeleteError}
          </p>
        )}
        {loading ? (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <SpinnerGap size={16} className="animate-spin" />
            {t("common.loading")}
          </div>
        ) : sessions.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("sessions.archiveEmpty")}</p>
        ) : (
          <div className="divide-y divide-border/50">
            {sessions.map((session) => {
              const pending = pendingSessionId === session.id;
              const selected = allArchivedSelected ? !excludedSessionIds.has(session.id) : selectedSessionIds.has(session.id);
              return (
                <div key={session.id} className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
                  {selectionMode && (
                    <Input
                      type="checkbox"
                      checked={selected}
                      disabled={bulkDeleting}
                      aria-label={t("sessions.select")}
                      className="size-4 shrink-0 cursor-pointer appearance-auto rounded border-input p-0 shadow-none accent-primary"
                      onChange={() => toggleSelection(session.id)}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{session.title}</p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {[session.project_name, formatRelativeTime(session.updated_at, t)].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  {!selectionMode && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        onClick={() => restoreSession(session.id)}
                      >
                        {t("sessions.restore")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-muted-foreground hover:text-destructive"
                        disabled={pending}
                        title={t("sessions.permanentlyDelete")}
                        onClick={() => setDeleteTarget(session)}
                      >
                        <Trash size={16} />
                      </Button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {!loading && total > ARCHIVE_PAGE_SIZE && (
          <div className="mt-4 flex items-center justify-between border-t pt-4">
            <span className="text-xs text-muted-foreground">{t('sessions.archiveTotal', { count: total })}</span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="icon" className="size-7" disabled={page <= 1} onClick={() => setPage((current) => current - 1)} aria-label={t('sessions.previousPage')}>
                <CaretLeft size={14} />
              </Button>
              <span className="text-xs text-muted-foreground">{t('sessions.archivePage', { page, total: totalPages })}</span>
              <Button variant="outline" size="icon" className="size-7" disabled={page >= totalPages} onClick={() => setPage((current) => current + 1)} aria-label={t('sessions.nextPage')}>
                <CaretRight size={14} />
              </Button>
            </div>
          </div>
        )}
      </SettingsCard>

      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sessions.permanentlyDeleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("sessions.permanentlyDeleteDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pendingSessionId !== null}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              disabled={pendingSessionId !== null}
              onClick={permanentlyDeleteSession}
            >
              {t("sessions.permanentlyDelete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={bulkDeleteOpen} onOpenChange={(open) => !bulkDeleting && setBulkDeleteOpen(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sessions.bulkDeleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("sessions.bulkDeleteDesc", { count: selectedSessionIds.size })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkDeleting}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              disabled={bulkDeleting}
              onClick={permanentlyDeleteSelectedSessions}
            >
              {t("sessions.deleteSelected")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
