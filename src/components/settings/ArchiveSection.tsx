"use client";

import { useCallback, useEffect, useState } from "react";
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
import { SpinnerGap, Trash } from "@/components/ui/icon";
import { SettingsCard } from "@/components/patterns/SettingsCard";
import { formatRelativeTime } from "@/components/layout/chat-list-utils";
import { useTranslation } from "@/hooks/useTranslation";
import type { ChatSession } from "@/types";

export function ArchiveSection() {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChatSession | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      const response = await fetch("/api/chat/sessions?status=archived");
      if (!response.ok) return;
      const data = await response.json() as { sessions?: ChatSession[] };
      setSessions(data.sessions ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  const restoreSession = async (sessionId: string) => {
    setPendingSessionId(sessionId);
    try {
      const response = await fetch(`/api/chat/sessions/${sessionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "active" }),
      });
      if (response.ok) setSessions((current) => current.filter((session) => session.id !== sessionId));
    } finally {
      setPendingSessionId(null);
    }
  };

  const permanentlyDeleteSession = async () => {
    if (!deleteTarget) return;
    const sessionId = deleteTarget.id;
    setPendingSessionId(sessionId);
    try {
      const response = await fetch(`/api/chat/sessions/${sessionId}`, { method: "DELETE" });
      if (response.ok) {
        setSessions((current) => current.filter((session) => session.id !== sessionId));
        setDeleteTarget(null);
      }
    } finally {
      setPendingSessionId(null);
    }
  };

  return (
    <div className="space-y-6">
      <SettingsCard
        title={t("sessions.archiveManagement")}
        description={t("sessions.archiveDescription")}
      >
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
              return (
                <div key={session.id} className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{session.title}</p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {[session.project_name, formatRelativeTime(session.updated_at, t)].filter(Boolean).join(" · ")}
                    </p>
                  </div>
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
                </div>
              );
            })}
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
    </div>
  );
}
