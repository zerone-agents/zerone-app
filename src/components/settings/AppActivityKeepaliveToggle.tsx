"use client";

import { useCallback, useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { FieldRow } from "@/components/patterns/FieldRow";
import { useTranslation } from "@/hooks/useTranslation";
import { BatteryWarning } from "@/components/ui/icon";
import { APP_ACTIVITY_KEEPALIVE_CHANGED_EVENT } from "@/hooks/useAppActivityKeepaliveBatteryWarning";

export function AppActivityKeepaliveToggle() {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(false);
  const [onBatteryPower, setOnBatteryPower] = useState(false);

  const refreshPowerSource = useCallback(async () => {
    const powerSource = await window.electronAPI?.power?.getPowerSource?.();
    setOnBatteryPower(powerSource?.onBatteryPower === true);
  }, []);

  useEffect(() => {
    fetch("/api/settings/app")
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        const isEnabled = data?.settings?.app_activity_keepalive === "true";
        setEnabled(isEnabled);
        void window.electronAPI?.power?.setApplicationActivityKeepalive(isEnabled);
        void refreshPowerSource();
      })
      .catch(() => {});
  }, [refreshPowerSource]);

  useEffect(() => window.electronAPI?.power?.onPowerSourceChanged?.(setOnBatteryPower), []);

  const handleToggle = useCallback(async (checked: boolean) => {
    const response = await fetch("/api/settings/app", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { app_activity_keepalive: checked ? "true" : "" } }),
    });
    if (!response.ok) return;

    await window.electronAPI?.power?.setApplicationActivityKeepalive(checked);
    setEnabled(checked);
    window.dispatchEvent(new Event(APP_ACTIVITY_KEEPALIVE_CHANGED_EVENT));
    if (checked) void refreshPowerSource();
  }, [refreshPowerSource]);

  return (
    <div>
      <FieldRow
        label={t("settings.appActivityKeepalive")}
        description={t("settings.appActivityKeepaliveDesc")}
        separator
      >
        <Switch checked={enabled} onCheckedChange={handleToggle} />
      </FieldRow>
      {enabled && onBatteryPower && (
        <div className="mt-2 flex items-center gap-1 rounded-lg border border-status-warning-border bg-status-warning-muted px-3 py-1.5 text-[13px] text-status-warning-foreground">
          <BatteryWarning size={15} className="mt-px shrink-0" />
          <span>{t("settings.appActivityKeepaliveBatteryWarning")}</span>
        </div>
      )}
    </div>
  );
}
