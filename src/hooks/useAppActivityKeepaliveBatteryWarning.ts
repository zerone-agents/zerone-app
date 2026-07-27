"use client";

import { useCallback, useEffect, useState } from "react";

export const APP_ACTIVITY_KEEPALIVE_CHANGED_EVENT = "app-activity-keepalive-changed";

export function useAppActivityKeepaliveBatteryWarning(): boolean {
  const [showWarning, setShowWarning] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/settings/app");
      if (!response.ok) return;
      const data = await response.json();
      const enabled = data?.settings?.app_activity_keepalive === "true";
      const powerSource = await window.electronAPI?.power?.getPowerSource?.();
      setShowWarning(enabled && powerSource?.onBatteryPower === true);
    } catch {
      setShowWarning(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => void refresh());
    window.addEventListener(APP_ACTIVITY_KEEPALIVE_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(APP_ACTIVITY_KEEPALIVE_CHANGED_EVENT, refresh);
  }, [refresh]);

  useEffect(() => window.electronAPI?.power?.onPowerSourceChanged?.(() => void refresh()), [refresh]);

  return showWarning;
}
