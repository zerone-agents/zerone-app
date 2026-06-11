"use client";

import { createContext, useContext } from "react";

export type PanelContent = "files" | "tasks";

export interface PanelContextValue {
  // --- Chat list panel state ---
  chatListOpen: boolean;
  setChatListOpen: (open: boolean) => void;

  // --- New independent panel states ---
  fileTreeOpen: boolean;
  setFileTreeOpen: (open: boolean) => void;
  previewOpen: boolean;
  setPreviewOpen: (open: boolean) => void;
  terminalOpen: boolean;
  setTerminalOpen: (open: boolean) => void;

  // --- Preserved from old API ---
  workingDirectory: string;
  setWorkingDirectory: (dir: string) => void;
  workspaceDirectory: string;
  setWorkspaceDirectory: (dir: string) => void;
  extraDirectories: string[];
  setExtraDirectories: (dirs: string[]) => void;
  sessionId: string;
  setSessionId: (id: string) => void;
  sessionTitle: string;
  setSessionTitle: (title: string) => void;
  streamingSessionId: string;
  setStreamingSessionId: (id: string) => void;
  pendingApprovalSessionId: string;
  setPendingApprovalSessionId: (id: string) => void;
  /** All sessions with active streams (supports multi-session streaming) */
  activeStreamingSessions: Set<string>;
  /** All sessions with pending permission approval */
  pendingApprovalSessionIds: Set<string>;
  /** Sessions that completed streaming but user hasn't opened yet */
  completedSessions: Set<string>;
  /** Mark a session as read (remove from completedSessions) */
  markSessionRead: (sessionId: string) => void;
  previewFile: string | null;
  setPreviewFile: (path: string | null) => void;
  isUserBound: boolean;
  setIsUserBound: (bound: boolean) => void;
  maxPreviewWidth: number;
  setMaxPreviewWidth: (width: number) => void;
  fileTreeOverlayVisible: boolean;
  setFileTreeOverlayVisible: (v: boolean) => void;
  fileTreeOverlayLocked: boolean;
  setFileTreeOverlayLocked: (v: boolean) => void;
  /** Resolve the correct baseDir for a file based on which directory it belongs to */
  resolveBaseDir: (filePath: string) => string | undefined;
}

export const PanelContext = createContext<PanelContextValue | null>(null);

export function usePanel(): PanelContextValue {
  const ctx = useContext(PanelContext);
  if (!ctx) {
    throw new Error("usePanel must be used within a PanelProvider");
  }
  return ctx;
}
