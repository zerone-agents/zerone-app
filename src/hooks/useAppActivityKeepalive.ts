"use client";

import { useEffect, useState } from "react";

export const APP_ACTIVITY_KEEPALIVE_CHANGED_EVENT = "app-activity-keepalive-changed";

export function useAppActivityKeepalive(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    const load = () => {
      void fetch("/api/settings/app")
        .then((response) => response.ok ? response.json() : null)
        .then((data) => setEnabled(data?.settings?.app_activity_keepalive === "true"))
        .catch(() => setEnabled(false));
    };
    const handleChange = (event: Event) => {
      setEnabled((event as CustomEvent<boolean>).detail);
    };

    load();
    window.addEventListener(APP_ACTIVITY_KEEPALIVE_CHANGED_EVENT, handleChange);
    return () => window.removeEventListener(APP_ACTIVITY_KEEPALIVE_CHANGED_EVENT, handleChange);
  }, []);

  return enabled;
}
