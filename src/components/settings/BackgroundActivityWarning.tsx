"use client";

import { Warning } from "@/components/ui/icon";
import { useAppActivityKeepalive } from "@/hooks/useAppActivityKeepalive";
import { useTranslation } from "@/hooks/useTranslation";
import { cn } from "@/lib/utils";

export function BackgroundActivityWarning({ messageKey, className }: { messageKey: "memory" | "cron"; className?: string }) {
  const { t } = useTranslation();
  const keepaliveEnabled = useAppActivityKeepalive();

  if (keepaliveEnabled !== false) return null;

  return (
    <div className={cn("flex items-start gap-2 rounded-lg border border-status-warning-border bg-status-warning-muted px-3 py-2.5", className)}>
      <Warning size={16} className="mt-0.5 shrink-0 text-status-warning-foreground" />
      <div className="min-w-0 text-sm text-status-warning-foreground">
        <p className="font-medium">{t("settings.appActivityKeepaliveWarningTitle")}</p>
        <p className="mt-0.5">{t(`settings.appActivityKeepaliveWarning.${messageKey}`)}</p>
      </div>
    </div>
  );
}
