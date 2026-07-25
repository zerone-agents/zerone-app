"use client";

import { Warning } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { useAppActivityKeepalive } from "@/hooks/useAppActivityKeepalive";
import { useTranslation } from "@/hooks/useTranslation";
import { cn } from "@/lib/utils";
import { useRouter } from "next/navigation";

export function BackgroundActivityWarning({ messageKey, className }: { messageKey: "memory" | "cron"; className?: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const keepaliveEnabled = useAppActivityKeepalive();

  if (keepaliveEnabled !== false) return null;

  return (
    <div className={cn("flex items-center justify-between gap-3 rounded-lg border border-status-warning-border bg-status-warning-muted px-3 py-2.5", className)}>
      <div className="flex min-w-0 items-start gap-2">
      <Warning size={16} className="mt-0.5 shrink-0 text-status-warning-foreground" />
      <div className="min-w-0 text-sm text-status-warning-foreground">
        <p className="font-medium">{t("settings.appActivityKeepaliveWarningTitle")}</p>
        <p className="mt-0.5">{t(`settings.appActivityKeepaliveWarning.${messageKey}`)}</p>
      </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="shrink-0 border-status-warning-border bg-background text-status-warning-foreground hover:bg-background/80"
        onClick={() => router.push("/settings?highlight=app-activity-keepalive#general")}
      >
        {t("settings.appActivityKeepaliveWarning.goToSettings")}
      </Button>
    </div>
  );
}
