'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslation } from '@/hooks/useTranslation';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { Button } from '@/components/ui/button';
import { Plus, SpinnerGap } from '@/components/ui/icon';
import { getAgentBranding } from '@/lib/agent-branding';
import { AgentSkillDialog } from '@/components/agents/AgentSkillDialog';
import type { RemoteAgent } from '@/types';

// ── Agent Icon Component ──

function AgentIcon({ agent }: { agent: RemoteAgent }) {
  const branding = getAgentBranding(agent.id);
  const FallbackIcon = branding.icon;

  if (agent.config.icon) {
    return (
      <img
        src={agent.config.icon}
        alt=""
        className="h-8 w-8 object-contain"
        onError={(e) => { e.currentTarget.style.display = 'none'; }}
      />
    );
  }

  return <FallbackIcon c={branding.color} />;
}

// ── Agent Card ──

function AgentCard({
  agent,
  resolveName,
  onNewChat,
  onConfigureSkills,
  localSkillCount,
}: {
  agent: RemoteAgent;
  resolveName: (name: { zh: string; en: string }) => string;
  onNewChat: (id: string) => void;
  onConfigureSkills: (agent: RemoteAgent) => void;
  localSkillCount: number;
}) {
  const branding = getAgentBranding(agent.id);
  const title = resolveName(agent.config.title);
  const description = resolveName(agent.config.description);
  const cloudSkills = agent.config.defaultSkills ?? [];

  return (
    <div className="group rounded-2xl border bg-card p-6 shadow-sm transition-[shadow,transform] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-md">
      <div className="flex flex-col items-center text-center">
        {/* Icon */}
        <div
          className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl mb-3 overflow-hidden"
          style={{ backgroundColor: branding.bg }}
        >
          <AgentIcon agent={agent} />
        </div>

        {/* Title */}
        <h2 className="text-base font-semibold text-foreground mb-1">{title}</h2>

        {/* Status indicator */}
        <div className="flex items-center gap-1.5 mb-2">
          <span
            className={`inline-block h-2 w-2 rounded-full ${
              agent.enabled ? 'bg-green-500' : 'bg-gray-400'
            }`}
          />
          <span className="text-xs text-muted-foreground">
            {agent.enabled ? '已激活' : '已禁用'}
          </span>
        </div>

        {/* Description */}
        <p className="text-xs leading-relaxed text-muted-foreground mb-3 line-clamp-3">
          {description}
        </p>

        {/* Skills count — cloud + local */}
        {(cloudSkills.length > 0 || localSkillCount > 0) && (
          <div className="flex items-center justify-center gap-2 mb-4">
            {cloudSkills.length > 0 && (
              <span className="inline-flex items-center rounded-full bg-muted px-2.5 py-0.5 text-[10px] text-muted-foreground">
                云端 {cloudSkills.length}
              </span>
            )}
            {localSkillCount > 0 && (
              <span className="inline-flex items-center rounded-full bg-muted px-2.5 py-0.5 text-[10px] text-muted-foreground">
                本地 {localSkillCount}
              </span>
            )}
          </div>
        )}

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
      </div>
    </div>
  );
}

// ── Page ──

export default function AgentsPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { agents, loading, error, refresh, resolveName } = useRemoteAgents();
  const [skillDialogAgent, setSkillDialogAgent] = useState<RemoteAgent | null>(null);
  const [localSkillCount, setLocalSkillCount] = useState(0);

  useEffect(() => {
    fetch('/api/skills?scope=global')
      .then((r) => r.json())
      .then((data: { skills?: Array<{ name: string }> }) => {
        setLocalSkillCount(data.skills?.length ?? 0);
      })
      .catch(() => setLocalSkillCount(0));
  }, []);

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
              .filter((a) => a.enabled)
              .sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0))
              .map((agent) => (
                <AgentCard
                  key={agent.id}
                  agent={agent}
                  resolveName={resolveName}
                  onNewChat={handleNewChat}
                  onConfigureSkills={handleConfigureSkills}
                  localSkillCount={localSkillCount}
                />
              ))}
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
        />
      )}
    </div>
  );
}
