'use client';

import { useRouter } from 'next/navigation';
import { useTranslation } from '@/hooks/useTranslation';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { Button } from '@/components/ui/button';
import { Plus, SpinnerGap } from '@/components/ui/icon';
import { getAgentBranding } from '@/lib/agent-branding';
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
}: {
  agent: RemoteAgent;
  resolveName: (name: { zh: string; en: string }) => string;
  onNewChat: (id: string) => void;
}) {
  const branding = getAgentBranding(agent.id);
  const title = resolveName(agent.config.title);
  const description = resolveName(agent.config.description);
  const skills = agent.config.defaultSkills ?? [];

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

        {/* Version badge */}
        <span className="text-[10px] text-muted-foreground mb-2">v{agent.version}</span>

        {/* Description */}
        <p className="text-xs leading-relaxed text-muted-foreground mb-3 line-clamp-3">
          {description}
        </p>

        {/* Default Skills */}
        {skills.length > 0 && (
          <div className="flex flex-wrap items-center justify-center gap-1.5 mb-3">
            {skills.map((skill) => (
              <span
                key={skill}
                className="inline-block rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground"
              >
                {skill}
              </span>
            ))}
          </div>
        )}

        {/* Action */}
        <Button size="sm" onClick={() => onNewChat(agent.id)} className="gap-1.5">
          <Plus size={16} weight="bold" />
          开始对话
        </Button>
      </div>
    </div>
  );
}

// ── Page ──

export default function AgentsPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { agents, loading, error, refresh, resolveName } = useRemoteAgents();

  const handleNewChat = (agentId: string) => {
    router.push(`/chat?agent=${encodeURIComponent(agentId)}`);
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
                />
              ))}
          </div>
        )}
      </div>
    </div>
  );
}
