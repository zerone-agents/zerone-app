"use client";

import { useMemo } from "react";
import type { UpdateContextValue } from "@/hooks/useUpdate";

/**
 * Update checker - currently disabled.
 * No longer using GitHub releases for updates.
 */
export function useUpdateChecker(): UpdateContextValue {
  return useMemo(() => ({
    updateInfo: null,
    checking: false,
    checkForUpdates: async () => {},
    downloadUpdate: async () => {},
    dismissUpdate: () => {},
    showDialog: false,
    setShowDialog: () => {},
    quitAndInstall: () => {},
  }), []);
}