"use client";

import { useState, useCallback, useEffect } from "react";
import { Switch } from "@/components/ui/switch";
import { useTranslation } from "@/hooks/useTranslation";
import { showToast } from "@/hooks/useToast";
import { FieldRow } from "@/components/patterns/FieldRow";
import { StatusBanner } from "@/components/patterns/StatusBanner";

export function AutoStartToggle() {
  const [enabled, setEnabled] = useState(false);
  const [supported, setSupported] = useState(() => !!window.electronAPI?.autoStart);
  const [loading, setLoading] = useState(() => !!window.electronAPI?.autoStart);
  const [error, setError] = useState<string | null>(null);
  const { t } = useTranslation();

  useEffect(() => {
    if (!window.electronAPI?.autoStart) return;
    window.electronAPI.autoStart
      .get()
      .then(async (status) => {
        let isEnabled = status.enabled;
        if (!isEnabled) {
          try {
            const res = await fetch("/api/settings/app");
            if (res.ok) {
              const data = await res.json();
              if (data.settings?.auto_start_enabled === "true") {
                isEnabled = true;
              }
            }
          } catch {}
        }
        setEnabled(isEnabled);
        setSupported(status.supported);
      })
      .catch(() => setSupported(false))
      .finally(() => setLoading(false));
  }, []);

  const handleToggle = useCallback(
    async (checked: boolean) => {
      setError(null);
      setEnabled(checked);
      try {
        const result = await window.electronAPI?.autoStart?.set(checked);
        if (result?.success) {
          fetch("/api/settings/app", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ settings: { auto_start_enabled: checked ? "true" : "" } }),
          }).catch(() => {});
          showToast({
            type: "success",
            message: t(checked ? "settings.autoStartEnabled" : "settings.autoStartDisabled"),
          });
        } else {
          setEnabled(!checked);
          setError(result?.errorCode || "unknown");
          showToast({ type: "error", message: t("settings.autoStartError") });
        }
      } catch {
        setEnabled(!checked);
        setError("unknown");
        showToast({ type: "error", message: t("settings.autoStartError") });
      }
    },
    [t]
  );

  if (!supported || loading) return null;

  return (
    <>
      <FieldRow
        label={t("settings.autoStart")}
        description={t("settings.autoStartDesc")}
        separator
      >
        <Switch checked={enabled} onCheckedChange={handleToggle} />
      </FieldRow>
      {error && (
        <StatusBanner variant="error">
          {t("settings.autoStartErrorDetail")}
        </StatusBanner>
      )}
    </>
  );
}
