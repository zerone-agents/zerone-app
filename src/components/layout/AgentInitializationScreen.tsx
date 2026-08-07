'use client';

import { Button } from '@/components/ui/button';
import { DynamicIcon } from '@/components/ui/dynamic-icon';
import { getAgentVisualBranding } from '@/lib/agent-branding';
import { useTranslation } from '@/hooks/useTranslation';
import { ArrowClockwise, SpinnerGap } from '@/components/ui/icon';
import type { AgentInitState } from '@/hooks/useAgentInit';

interface AgentInitializationScreenProps {
  state: AgentInitState;
  onRetry: () => void;
}

export function AgentInitializationScreen({ state, onRetry }: AgentInitializationScreenProps) {
  const { t } = useTranslation();
  const agent = state.agent;
  const branding = agent ? getAgentVisualBranding(agent.id, agent.config) : null;
  const isActivating = state.status === 'activating';
  const pct = state.totalCount > 0
    ? Math.round((state.completedCount / state.totalCount) * 100)
    : 0;

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6">
      <div className="flex w-full max-w-sm flex-col items-center text-center">
        {branding && agent ? (
          <div
            className="mb-5 flex h-16 w-16 items-center justify-center rounded-2xl"
            style={{ backgroundColor: branding.bg }}
          >
            <DynamicIcon
              name={agent.config.iconName}
              fallback={branding.icon}
              size={32}
              color={branding.color}
            />
          </div>
        ) : state.status !== 'error' ? (
          <SpinnerGap className="mb-5 size-8 animate-spin text-muted-foreground" />
        ) : null}

        <h1 className="text-lg font-semibold">
          {state.status === 'error'
            ? t('agents.init.error')
            : t('agents.init.title')}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {isActivating
            ? t('agents.downloadingSkills', {
                current: state.completedCount,
                total: state.totalCount,
              })
            : state.status === 'error'
              ? t('agents.init.errorNetwork')
              : t('agents.init.desc')}
        </p>

        {isActivating && (
          <div className="mt-6 w-full">
            <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
              <span>{state.completedCount}/{state.totalCount}</span>
              <span>{pct}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300 ease-out"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )}

        {state.status === 'error' && (
          <Button size="sm" className="mt-6 gap-1.5" onClick={onRetry}>
            <ArrowClockwise size={14} />
            {t('agents.retry')}
          </Button>
        )}
      </div>
    </main>
  );
}
