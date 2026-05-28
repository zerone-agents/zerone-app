'use client';

import { useState, useEffect, useCallback } from 'react';
import { getAgentVisualBranding } from '@/lib/agent-branding';
import { DynamicIcon } from '@/components/ui/dynamic-icon';
import { useRouter } from 'next/navigation';
import { useTranslation } from '@/hooks/useTranslation';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { useAgentActivation } from '@/hooks/useAgentActivation';
import { Button } from '@/components/ui/button';
import { Plus, SpinnerGap, ArrowClockwise, Notebook } from '@/components/ui/icon';
import { AgentSkillDialog } from '@/components/agents/AgentSkillDialog';
import { AgentMemorySheet } from '@/components/agents/AgentMemorySheet';
import { checkAgentNeedsUpdate, updateAgentSkills } from '@/lib/remote-agents';
import type { RemoteAgent, AgentActivationState } from '@/types';

function AgentIcon({ agent }: { agent: RemoteAgent }) {
  const branding = getAgentVisualBranding(agent.id, agent.config);
  return <DynamicIcon name={agent.config.iconName} fallback={branding.icon} size={24} color={branding.color} />;
}

function ActivationProgress({ current, total }: { current: number; total: number }) {
  const { t } = useTranslation();
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  return (
    <div className="w-full">
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-xs text-muted-foreground">
          {t('agents.downloadingSkills', { current, total })}
        </span>
        <span className="text-xs text-muted-foreground">{pct}%</span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
        <div
          className="h-full rounded-full bg-primary transition-all duration-300 ease-out"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function AgentCard({
  agent,
  resolveName,
  onNewChat,
  onConfigureSkills,
  onOpenMemory,
  onActivate,
  onRetry,
  onUpdateSkills,
  activationState,
  needsUpdate,
  updating,
}: {
  agent: RemoteAgent;
  resolveName: (name: { zh: string; en?: string }) => string;
  onNewChat: (id: string) => void;
  onConfigureSkills: (agent: RemoteAgent) => void;
  onOpenMemory?: (agent: RemoteAgent) => void;
  onActivate: (agent: RemoteAgent) => void;
  onRetry: (agent: RemoteAgent) => void;
  onUpdateSkills: (agent: RemoteAgent) => void;
  activationState?: AgentActivationState;
  needsUpdate?: boolean;
  updating?: boolean;
}) {
  const { t } = useTranslation();
  const branding = getAgentVisualBranding(agent.id, agent.config);
  const title = resolveName(agent.config.title);
  const description = resolveName(agent.config.description);

  const isActivated = activationState?.status === 'activated';
  const isDownloading =
    activationState?.status === 'downloading' ||
    activationState?.status === 'pending';
  const isError = activationState?.status === 'error';
  const isInactive = !isActivated && !isDownloading && !isError;

  return (
    <div className="group rounded-2xl border bg-card p-6 shadow-sm transition-[shadow,transform] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-md flex flex-col justify-between">
      <div>
        <div className="flex items-start gap-3 mb-3">
          <div
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl overflow-hidden"
            style={{ backgroundColor: branding.bg }}
          >
            <AgentIcon agent={agent} />
          </div>
          <div className="flex-1 min-w-0 pt-0.5">
            <h2 className="text-base font-semibold text-foreground truncate">{title}</h2>
            <div className="flex items-center gap-1.5 mt-1">
              <span
                className={`inline-block h-2 w-2 rounded-full ${
                  isActivated
                    ? 'bg-green-500'
                    : isError
                      ? 'bg-red-500'
                      : 'bg-gray-400'
                }`}
              />
              <span className="text-xs text-muted-foreground">
                {isActivated && needsUpdate
                  ? t('agents.skillsAvailable')
                  : isActivated
                    ? t('agents.activated')
                    : isError
                      ? t('agents.activationError')
                      : t('agents.notActivated')}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-col text-center">
          <p className="text-xs leading-relaxed text-muted-foreground mb-3 line-clamp-3 text-left">
            {description}
          </p>
        </div>
      </div>

      <div className="flex flex-col items-center text-center">
        {isInactive && (
          <Button
            size="sm"
            className="w-full gap-1.5"
            onClick={() => onActivate(agent)}
          >
            {t('agents.activate')}
          </Button>
        )}

        {isDownloading && (
          <ActivationProgress
            current={activationState?.completedCount ?? 0}
            total={activationState?.totalCount ?? 0}
          />
        )}

        {isError && (
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            onClick={() => onRetry(agent)}
          >
            <ArrowClockwise size={14} />
            {t('agents.retry')}
          </Button>
        )}

        {isActivated && needsUpdate && (
          <Button
            size="sm"
            className="w-full gap-1.5"
            disabled={updating}
            onClick={() => onUpdateSkills(agent)}
          >
            {updating ? (
              <>
                <SpinnerGap size={14} className="animate-spin" />
                {t('agents.updatingSkills')}
              </>
            ) : (
              <>
                <ArrowClockwise size={14} />
                {t('agents.updateSkills')}
              </>
            )}
          </Button>
        )}

        {isActivated && !needsUpdate && (
          <div className="flex items-center gap-2 w-full">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onOpenMemory?.(agent)}
              title={t('agents.memory.button')}
            >
              <Notebook size={16} />
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="flex-1"
              onClick={() => onConfigureSkills(agent)}
            >
              {t('agents.skillConfig')}
            </Button>
            <Button
              size="sm"
              className="flex-1 gap-1.5"
              onClick={() => onNewChat(agent.id)}
            >
              <Plus size={16} weight="bold" />
              {t('agents.newChat')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function AgentsPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { agents, loading, error, refresh, resolveName } = useRemoteAgents();
  const { activationMap, activateAgent, retryAgent } = useAgentActivation(agents);
  const [skillDialogAgent, setSkillDialogAgent] = useState<RemoteAgent | null>(null);
  const [memorySheetAgent, setMemorySheetAgent] = useState<{ id: string; name: string } | null>(null);
  const [needsUpdateMap, setNeedsUpdateMap] = useState<Record<string, boolean>>({});
  const [updatingAgentId, setUpdatingAgentId] = useState<string | null>(null);

  useEffect(() => {
    const checkUpdates = async () => {
      const activatedAgents = agents.filter(
        (a) => activationMap[a.id]?.status === 'activated'
      );
      const results: Record<string, boolean> = {};
      for (const agent of activatedAgents) {
        results[agent.id] = await checkAgentNeedsUpdate(agent);
      }
      setNeedsUpdateMap(results);
    };
    if (agents.length > 0) {
      void checkUpdates();
    }
  }, [agents, activationMap]);

  const handleUpdateSkills = useCallback(async (agent: RemoteAgent) => {
    setUpdatingAgentId(agent.id);
    try {
      await updateAgentSkills(agent);
      setNeedsUpdateMap((prev) => ({ ...prev, [agent.id]: false }));
    } finally {
      setUpdatingAgentId(null);
    }
  }, []);

  const handleNewChat = (agentId: string) => {
    router.push(`/chat?agent=${encodeURIComponent(agentId)}`);
  };

  const handleConfigureSkills = (agent: RemoteAgent) => {
    setSkillDialogAgent(agent);
  };

  const handleOpenMemory = (agent: RemoteAgent) =>
    setMemorySheetAgent({ id: agent.id, name: resolveName(agent.config.title) });

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-8 py-8">
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-foreground">{t('agents.title')}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{t('agents.subtitle')}</p>
        </div>

        {loading && agents.length === 0 && (
          <div className="flex items-center justify-center py-20">
            <SpinnerGap size={24} className="animate-spin text-muted-foreground" />
          </div>
        )}

        {error && !loading && agents.length === 0 && (
          <div className="flex flex-col items-center justify-center py-20 gap-4">
            <p className="text-sm text-destructive">{error}</p>
            <Button variant="outline" size="sm" onClick={() => void refresh()}>
              {t('agents.retry')}
            </Button>
          </div>
        )}

        {agents.length > 0 && (
          (() => {
            const activated = agents
              .filter((a) => activationMap[a.id]?.status === 'activated')
              .sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0));
            const notActivated = agents.filter(
              (a) => activationMap[a.id]?.status !== 'activated'
            );

            return (
              <>
                {activated.length > 0 && (
                  <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                    {activated.map((agent) => (
                      <AgentCard
                        key={agent.id}
                        agent={agent}
                        resolveName={resolveName}
                        onNewChat={handleNewChat}
                        onConfigureSkills={handleConfigureSkills}
                        onOpenMemory={handleOpenMemory}
                        onActivate={activateAgent}
                        onRetry={retryAgent}
                        onUpdateSkills={handleUpdateSkills}
                        activationState={activationMap[agent.id]}
                        needsUpdate={needsUpdateMap[agent.id]}
                        updating={updatingAgentId === agent.id}
                      />
                    ))}
                  </div>
                )}

                {notActivated.length > 0 && (
                  <>
                    <div className="my-6 h-px bg-border/50" />
                    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                      {notActivated.map((agent) => (
                        <AgentCard
                          key={agent.id}
                          agent={agent}
                          resolveName={resolveName}
                          onNewChat={handleNewChat}
                          onConfigureSkills={handleConfigureSkills}
                          onActivate={activateAgent}
                          onRetry={retryAgent}
                          onUpdateSkills={handleUpdateSkills}
                          activationState={activationMap[agent.id]}
                          needsUpdate={needsUpdateMap[agent.id]}
                          updating={updatingAgentId === agent.id}
                        />
                      ))}
                    </div>
                  </>
                )}
              </>
            );
          })()
        )}
      </div>

      {skillDialogAgent && (
        <AgentSkillDialog
          open={!!skillDialogAgent}
          onOpenChange={(open) => {
            if (!open) setSkillDialogAgent(null);
          }}
          agentId={skillDialogAgent.id}
          agentName={resolveName(skillDialogAgent.config.title)}
          cloudSkills={skillDialogAgent.config.defaultSkills ?? []}
          onSkillsChanged={() => {}}
        />
      )}

      <AgentMemorySheet
        open={!!memorySheetAgent}
        onOpenChange={(open) => {
          if (!open) setMemorySheetAgent(null);
        }}
        agentId={memorySheetAgent?.id ?? ''}
        agentName={memorySheetAgent?.name ?? ''}
      />
    </div>
  );
}
