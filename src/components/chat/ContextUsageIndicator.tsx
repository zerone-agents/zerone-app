'use client';

import type { Message, SessionStreamSnapshot } from '@/types';
import { useContextUsage } from '@/hooks/useContextUsage';
import { useTranslation } from '@/hooks/useTranslation';
import {
  HoverCard,
  HoverCardTrigger,
  HoverCardContent,
} from '@/components/ui/hover-card';

interface ContextUsageIndicatorProps {
  messages: Message[];
  modelName: string;
  snapshot?: SessionStreamSnapshot | null;
  contextWindow?: number;
}

function formatTokens(n: number): string {
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(n);
}

export function ContextUsageIndicator({ messages, modelName, snapshot, contextWindow }: ContextUsageIndicatorProps) {
  const { t } = useTranslation();
  const usage = useContextUsage(messages, modelName, snapshot, contextWindow);

  const size = 16;
  const strokeWidth = 2.5;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - usage.ratio * circumference;

  let strokeColor = 'text-muted-foreground';
  if (usage.hasData) {
    if (usage.ratio > 0.8) strokeColor = 'text-status-error-foreground';
    else if (usage.ratio > 0.6) strokeColor = 'text-status-warning-foreground';
    else strokeColor = 'text-zinc-600 dark:text-zinc-400';
  }

  return (
    <HoverCard openDelay={200} closeDelay={100}>
      <HoverCardTrigger asChild>
        <span className="inline-flex items-center justify-center p-1 cursor-default">
          <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="block">
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              strokeWidth={strokeWidth}
              className="stroke-muted"
            />
            {usage.hasData && usage.ratio > 0 && (
              <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                strokeWidth={strokeWidth}
                strokeDasharray={circumference}
                strokeDashoffset={offset}
                strokeLinecap="round"
                className={`${strokeColor} transition-all`}
                style={{ stroke: 'currentColor' }}
                transform={`rotate(-90 ${size / 2} ${size / 2})`}
              />
            )}
          </svg>
        </span>
      </HoverCardTrigger>
      <HoverCardContent side="top" align="center" className="w-56 p-3 text-xs">
        {!usage.hasData ? (
          <p className="text-muted-foreground">{t('context.noData')}</p>
        ) : (
          <div className="space-y-1.5">
            <p className="font-medium">{t('context.contextWindow')}</p>
            <div>
              {t('context.usageRatio', { used: Math.round(usage.ratio * 100), left: Math.round((1 - usage.ratio) * 100) })}
            </div>
            <div>
              {t('context.tokenCount', { used: formatTokens(usage.used), total: usage.contextWindow ? formatTokens(usage.contextWindow) : t('context.unknown') })}
            </div>
            <p className="text-[10px] text-muted-foreground pt-1 border-t border-border">
              {t('context.autoCompact')}
            </p>
          </div>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}
