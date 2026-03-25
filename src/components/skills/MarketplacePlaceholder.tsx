"use client";

import { useTranslation } from "@/hooks/useTranslation";
import { Storefront } from "@/components/ui/icon";

export function MarketplacePlaceholder() {
  const { t } = useTranslation();

  return (
    <div className="flex gap-4 flex-1 min-h-0">
      {/* Left placeholder */}
      <div className="w-64 shrink-0 flex flex-col border border-border rounded-lg">
        <div className="flex items-center justify-center h-64 text-muted-foreground">
          <div className="text-center">
            <Storefront size={32} className="mx-auto opacity-40" />
            <p className="text-xs mt-2">{t('skills.comingSoon')}</p>
          </div>
        </div>
      </div>
      {/* Right placeholder */}
      <div className="flex-1 min-w-0 border border-border rounded-lg">
        <div className="flex items-center justify-center h-full text-muted-foreground">
          <div className="text-center">
            <Storefront size={48} className="mx-auto opacity-20" />
            <p className="text-sm">{t('skills.comingSoon')}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
