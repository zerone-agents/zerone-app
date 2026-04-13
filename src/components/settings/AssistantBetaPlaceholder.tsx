"use client";

import { useTranslation } from "@/hooks/useTranslation";

export function AssistantBetaPlaceholder() {
  const { t } = useTranslation();

  return (
    <div className="rounded-lg border border-border/50 p-6">
      <h2 className="text-sm font-medium">{t('settings.assistant')} (Beta)</h2>
      <p className="text-xs text-muted-foreground mt-3">
        此功能正在开发中，敬请期待。
      </p>
    </div>
  );
}