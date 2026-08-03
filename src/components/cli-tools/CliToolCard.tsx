"use client";

import { useTranslation } from "@/hooks/useTranslation";
import type { TranslationKey } from "@/i18n";
import type { CliToolDefinition, CliToolRuntimeInfo } from "@/types";

interface CliToolCardProps {
  tool: CliToolDefinition;
  runtimeInfo?: CliToolRuntimeInfo;
  variant: 'installed' | 'recommended';
  onDetail: () => void;
  locale: string;
}

export function CliToolCard({
  tool,
  runtimeInfo,
  variant,
  onDetail,
  locale,
}: CliToolCardProps) {
  const { t } = useTranslation();
  const isZh = locale === 'zh';

  const summary = isZh ? tool.summaryZh : tool.summaryEn;

  return (
    <div
      className="flex items-center gap-3 rounded-lg border border-border/40 px-3 py-2.5 hover:bg-muted/50 cursor-pointer transition-colors"
      onClick={onDetail}
    >
      {/* Content */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <h3 className="font-medium text-sm truncate">{tool.name}</h3>
          {/* Category tags inline */}
          {tool.categories.map(cat => (
            <span
              key={cat}
              className="inline-block rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground shrink-0"
            >
              {t(`cliTools.category.${cat}` as TranslationKey)}
            </span>
          ))}
          {/* Version for installed */}
          {variant === 'installed' && runtimeInfo?.version && (
            <span className="text-xs text-muted-foreground shrink-0">
              v{runtimeInfo.version}
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground mt-0.5 truncate">
          {summary || t('cliTools.noDescription' as TranslationKey)}
        </p>
      </div>

    </div>
  );
}
