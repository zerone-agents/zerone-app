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
      .then((status) => {
        setEnabled(status.enabled);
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
