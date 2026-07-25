"use client";

import { useCallback, useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { FieldRow } from "@/components/patterns/FieldRow";
import { useTranslation } from "@/hooks/useTranslation";
import { APP_ACTIVITY_KEEPALIVE_CHANGED_EVENT } from "@/hooks/useAppActivityKeepalive";

export function AppActivityKeepaliveToggle({ highlight = false }: { highlight?: boolean }) {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    fetch("/api/settings/app")
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        const isEnabled = data?.settings?.app_activity_keepalive === "true";
        setEnabled(isEnabled);
        void window.electronAPI?.power?.setApplicationActivityKeepalive(isEnabled);
      })
      .catch(() => {});
  }, []);

  const handleToggle = useCallback(async (checked: boolean) => {
    const response = await fetch("/api/settings/app", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { app_activity_keepalive: checked ? "true" : "" } }),
    });
    if (!response.ok) return;

    await window.electronAPI?.power?.setApplicationActivityKeepalive(checked);
    setEnabled(checked);
    window.dispatchEvent(new CustomEvent(APP_ACTIVITY_KEEPALIVE_CHANGED_EVENT, { detail: checked }));
  }, []);

  return (
    <FieldRow
      label={t("settings.appActivityKeepalive")}
      description={t("settings.appActivityKeepaliveDesc")}
      separator
      className={highlight ? "-mx-3 rounded-lg border-2 border-status-warning-border bg-status-warning-muted/20 px-3 py-3" : undefined}
    >
      <Switch checked={enabled} onCheckedChange={handleToggle} />
    </FieldRow>
  );
}
