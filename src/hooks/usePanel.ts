"use client";

import { createContext, useContext } from "react";
import type { RightWorkspaceController } from "./useRightWorkspace";

export type PanelContent = "files" | "tasks";

export interface PanelContextValue {
  rightWorkspace: RightWorkspaceController;
  chatListOpen: boolean;
  setChatListOpen: (open: boolean) => void;
  fileTreeOpen: boolean;
  setFileTreeOpen: (open: boolean) => void;
  previewOpen: boolean;
  setPreviewOpen: (open: boolean) => void;
  workingDirectory: string;
  setWorkingDirectory: (dir: string) => void;
  workspaceDirectory: string;
  setWorkspaceDirectory: (dir: string) => void;
  sessionId: string;
  setSessionId: (id: string) => void;
  sessionTitle: string;
  setSessionTitle: (title: string) => void;
  streamingSessionId: string;
  setStreamingSessionId: (id: string) => void;
  pendingApprovalSessionId: string;
  setPendingApprovalSessionId: (id: string) => void;
  previewFile: string | null;
  previewMode: "file" | "diff";
  previewRevision: string | null;
  setPreviewFile: (path: string | null, mode?: "file" | "diff", revision?: string | null) => boolean;
  setPreviewDiscardGuard: (guard: (() => boolean) | null) => void;
  confirmPreviewNavigation: () => boolean;
  isUserBound: boolean;
  setIsUserBound: (bound: boolean) => void;
  maxPreviewWidth: number;
  setMaxPreviewWidth: (width: number) => void;
  fileTreeOverlayVisible: boolean;
  setFileTreeOverlayVisible: (v: boolean) => void;
  fileTreeOverlayLocked: boolean;
  setFileTreeOverlayLocked: (v: boolean) => void;
  resolveBaseDir: (filePath: string) => string | undefined;
}

export interface StreamingContextValue {
  activeStreamingSessions: Set<string>;
  pendingApprovalSessionIds: Set<string>;
  completedSessions: Set<string>;
  markSessionRead: (sessionId: string) => void;
}

export const PanelContext = createContext<PanelContextValue | null>(null);
export const StreamingContext = createContext<StreamingContextValue | null>(null);

export function usePanel(): PanelContextValue {
  const ctx = useContext(PanelContext);
  if (!ctx) {
    throw new Error("usePanel must be used within a PanelProvider");
  }
  return ctx;
}

export function useStreaming(): StreamingContextValue {
  const ctx = useContext(StreamingContext);
  if (!ctx) {
    throw new Error("useStreaming must be used within a StreamingProvider");
  }
  return ctx;
}
