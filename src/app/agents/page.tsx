'use client';

import { useState, useEffect } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useTranslation } from '@/hooks/useTranslation';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { useAgentActivation } from '@/hooks/useAgentActivation';
import { Button } from '@/components/ui/button';
import { Plus, SpinnerGap, ArrowClockwise } from '@/components/ui/icon';
import { getAgentBranding } from '@/lib/agent-branding';
import { AgentSkillDialog } from '@/components/agents/AgentSkillDialog';
import { fetchCloudSkills } from '@/lib/skill-api';
import type { RemoteAgent, AgentActivationState } from '@/types';

// ── Agent Icon Component ──

function AgentIcon({ agent }: { agent: RemoteAgent }) {
  const branding = getAgentBranding(agent.id);
  const FallbackIcon = branding.icon;

  if (agent.config.icon) {
    return (
      <Image
        src={agent.config.icon}
        alt=""
        width={32}
        height={32}
        className="h-8 w-8 object-contain"
        onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
      />
    );
  }

  return <FallbackIcon size={24} color={branding.color} />;
}

// ── Progress Bar ──

function ActivationProgress({ current, total }: { current: number; total: number }) {
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  return (
    <div className="w-full">
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-xs text-muted-foreground">
          正在下载技能... ({current}/{total})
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

// ── Agent Card ──

function AgentCard({
  agent,
  resolveName,
  onNewChat,
  onConfigureSkills,
  onRetry,
  enabledExpertCount,
  enabledCommunityCount,
  enabledCustomCount,
  activationState,
}: {
  agent: RemoteAgent;
  resolveName: (name: { zh: string; en?: string }) => string;
  onNewChat: (id: string) => void;
  onConfigureSkills: (agent: RemoteAgent) => void;
  onRetry: (agent: RemoteAgent) => void;
  enabledExpertCount: number;
  enabledCommunityCount: number;
  enabledCustomCount: number;
  activationState?: AgentActivationState;
}) {
  const { t } = useTranslation();
  const branding = getAgentBranding(agent.id);
  const title = resolveName(agent.config.title);
  const description = resolveName(agent.config.description);

  const isActivated = activationState?.status === 'activated';
  const isDownloading =
    activationState?.status === 'downloading' ||
    activationState?.status === 'pending';
  const isError = activationState?.status === 'error';

  return (
    <div className="group rounded-2xl border bg-card p-6 shadow-sm transition-[shadow,transform] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-md">
      <div className="flex flex-col">
        {/* Icon + Title row */}
        <div className="flex items-start gap-3 mb-4">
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
                {isActivated ? '已激活' : isError ? '激活失败' : '未激活'}
              </span>
            </div>
          </div>
        </div>

        {/* Centered content */}
        <div className="flex flex-col items-center text-center">
          {/* Description */}
          <p className="text-xs leading-relaxed text-muted-foreground mb-3 line-clamp-3">
            {description}
          </p>

          {/* State-specific content */}
          {isDownloading && (
            <div className="w-full mb-4">
              <ActivationProgress
                current={activationState?.completedCount ?? 0}
                total={activationState?.totalCount ?? 0}
              />
            </div>
          )}

          {isError && (
            <div className="w-full mb-4">
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => onRetry(agent)}
              >
                <ArrowClockwise size={14} />
                重试
              </Button>
            </div>
          )}

          {isActivated && (
            <>
              {/* Skills count */}
              <div className="flex items-center justify-center gap-2 mb-4">
                {enabledExpertCount > 0 && (
                  <span className="inline-flex items-center rounded-full bg-muted px-2.5 py-0.5 text-[10px] text-muted-foreground">
                    {t('skills.expert')} {enabledExpertCount}
                  </span>
                )}
                {enabledCommunityCount > 0 && (
                  <span className="inline-flex items-center rounded-full bg-muted px-2.5 py-0.5 text-[10px] text-muted-foreground">
                    {t('skills.community')} {enabledCommunityCount}
                  </span>
                )}
                {enabledCustomCount > 0 && (
                  <span className="inline-flex items-center rounded-full bg-muted px-2.5 py-0.5 text-[10px] text-muted-foreground">
                    {t('skills.custom')} {enabledCustomCount}
                  </span>
                )}
              </div>

              {/* Actions */}
              <div className="flex items-center gap-2 w-full">
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onClick={() => onConfigureSkills(agent)}
                >
                  技能配置
                </Button>
                <Button
                  size="sm"
                  className="flex-1 gap-1.5"
                  onClick={() => onNewChat(agent.id)}
                >
                  <Plus size={16} weight="bold" />
                  对话
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Page ──

export default function AgentsPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { agents, loading, error, refresh, resolveName } = useRemoteAgents();
  const { activationMap, retryAgent } = useAgentActivation(agents);
  const [skillDialogAgent, setSkillDialogAgent] = useState<RemoteAgent | null>(null);
  const [enabledSkillsMap, setEnabledSkillsMap] = useState<Record<string, string[]>>({});
  const [skillsVersion, setSkillsVersion] = useState(0);
  const [cloudSkillsMap, setCloudSkillsMap] = useState<Map<
    string,
    { type: string; description: string }
  >>(new Map());

  // Fetch cloud skills metadata
  useEffect(() => {
    fetchCloudSkills().then((result) => {
      if (result.skills.size > 0) {
        setCloudSkillsMap(result.skills);
      }
    }).catch(() => {});
  }, []);

  // Fetch skill counts for activated agents
  useEffect(() => {
    const activatedAgentIds = agents
      .filter((a) => activationMap[a.id]?.status === 'activated')
      .map((a) => a.id);
    if (activatedAgentIds.length === 0) return;
    fetch(`/api/agents/skills-count?agentIds=${encodeURIComponent(activatedAgentIds.join(','))}`)
      .then((r) => r.json())
      .then((data: { skills?: Record<string, string[]> }) => {
        if (data.skills) setEnabledSkillsMap(data.skills);
      })
      .catch(() => {});
  }, [agents, activationMap, skillsVersion]);

  const handleNewChat = (agentId: string) => {
    router.push(`/chat?agent=${encodeURIComponent(agentId)}`);
  };

  const handleConfigureSkills = (agent: RemoteAgent) => {
    setSkillDialogAgent(agent);
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-8 py-8">
        {/* Header */}
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-foreground">{t('agents.title')}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{t('agents.subtitle')}</p>
        </div>

        {/* Loading */}
        {loading && agents.length === 0 && (
          <div className="flex items-center justify-center py-20">
            <SpinnerGap size={24} className="animate-spin text-muted-foreground" />
          </div>
        )}

        {/* Error */}
        {error && !loading && agents.length === 0 && (
          <div className="flex flex-col items-center justify-center py-20 gap-4">
            <p className="text-sm text-destructive">{error}</p>
            <Button variant="outline" size="sm" onClick={() => void refresh()}>
              重试
            </Button>
          </div>
        )}

        {/* Card Grid */}
        {agents.length > 0 && (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {agents
              .sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0))
              .map((agent) => {
                const activationState = activationMap[agent.id];
                const enabledSkills = enabledSkillsMap[agent.id] ?? [];

                // Count by category
                let enabledExpertCount = 0;
                let enabledCommunityCount = 0;
                let enabledCustomCount = 0;

                for (const skillName of enabledSkills) {
                  const skillType = cloudSkillsMap.get(skillName)?.type;
                  if (skillType === 'expert') {
                    enabledExpertCount++;
                  } else if (skillType === 'community') {
                    enabledCommunityCount++;
                  } else {
                    enabledCustomCount++;
                  }
                }

                return (
                  <AgentCard
                    key={agent.id}
                    agent={agent}
                    resolveName={resolveName}
                    onNewChat={handleNewChat}
                    onConfigureSkills={handleConfigureSkills}
                    onRetry={retryAgent}
                    enabledExpertCount={enabledExpertCount}
                    enabledCommunityCount={enabledCommunityCount}
                    enabledCustomCount={enabledCustomCount}
                    activationState={activationState}
                  />
                );
              })}
          </div>
        )}
      </div>

      {/* Skill Config Dialog */}
      {skillDialogAgent && (
        <AgentSkillDialog
          open={!!skillDialogAgent}
          onOpenChange={(open) => {
            if (!open) setSkillDialogAgent(null);
          }}
          agentId={skillDialogAgent.id}
          agentName={resolveName(skillDialogAgent.config.title)}
          cloudSkills={skillDialogAgent.config.defaultSkills ?? []}
          onSkillsChanged={() => setSkillsVersion((v) => v + 1)}
        />
      )}
    </div>
  );
}
