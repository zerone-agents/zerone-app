'use client';

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { DynamicIcon } from '@/components/ui/dynamic-icon';
import { getAgentVisualBranding } from '@/lib/agent-branding';
import { useTranslation } from '@/hooks/useTranslation';
import { ArrowClockwise } from '@/components/ui/icon';
import type { AgentInitState } from '@/hooks/useAgentInit';

interface AgentActivationModalProps {
  state: AgentInitState;
  onRetry: () => void;
}

export function AgentActivationModal({ state, onRetry }: AgentActivationModalProps) {
  const { t } = useTranslation();

  if (state.status === 'idle' || state.status === 'done') return null;

  const agent = state.agent;
  const branding = agent ? getAgentVisualBranding(agent.id, agent.config) : null;

  const pct = state.status === 'installing-tools'
    ? (state.toolInstallProgress?.percent ?? 0)
    : state.totalCount > 0
      ? Math.round((state.completedCount / state.totalCount) * 100)
      : 0;

  const progressLabel = state.status === 'installing-tools' && state.toolInstallProgress
    ? state.toolInstallProgress.status === 'done'
      ? t('agents.init.toolReady')
      : state.toolInstallProgress.toolId
        ? `${state.toolInstallProgress.toolId}: ${state.toolInstallProgress.status}`
        : state.toolInstallProgress.status
    : state.status === 'activating'
      ? `${state.completedCount}/${state.totalCount}`
      : '';

  return (
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
        className="sm:max-w-sm"
      >
        <DialogHeader className="items-center text-center">
          {branding && agent && (
            <div
              className="flex h-16 w-16 items-center justify-center rounded-2xl mb-2"
              style={{ backgroundColor: branding.bg }}
            >
              <DynamicIcon
                name={agent.config.iconName}
                fallback={branding.icon}
                size={32}
                color={branding.color}
              />
            </div>
          )}
          <DialogTitle>
            {state.status === 'error'
              ? t('agents.init.error')
              : t('agents.init.title')}
          </DialogTitle>
          <DialogDescription>
            {state.status === 'installing-tools'
              ? t('agents.init.installingTools')
              : state.status === 'loading'
                ? t('agents.init.desc')
                : state.status === 'activating'
                  ? t('agents.downloadingSkills', {
                      current: state.completedCount,
                      total: state.totalCount,
                    })
                  : state.status === 'error'
                    ? t('agents.init.errorNetwork')
                    : ''}
          </DialogDescription>
        </DialogHeader>

        {(state.status === 'loading' || state.status === 'activating' || state.status === 'installing-tools') && (
          <div className="mt-4">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs text-muted-foreground">
                {progressLabel}
              </span>
              <span className="text-xs text-muted-foreground">{pct}%</span>
            </div>
            <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300 ease-out"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )}

        {state.status === 'error' && (
          <div className="mt-4 flex justify-center">
            <Button size="sm" className="gap-1.5" onClick={onRetry}>
              <ArrowClockwise size={14} />
              {t('agents.retry')}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
