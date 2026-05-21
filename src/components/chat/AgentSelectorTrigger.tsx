'use client';

import { useTranslation } from '@/hooks/useTranslation';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { getAgentVisualBranding } from '@/lib/agent-branding';
import { getCachedAgent } from '@/lib/remote-agents';
import { Button } from '@/components/ui/button';
import { DynamicIcon } from '@/components/ui/dynamic-icon';
import { cn } from '@/lib/utils';
import { CaretDown, ChatCircleDots } from '@/components/ui/icon';

interface AgentSelectorTriggerProps {
  selectedAgentId: string | null;
  onClick: () => void;
}

export function AgentSelectorTrigger({ selectedAgentId, onClick }: AgentSelectorTriggerProps) {
  const { t } = useTranslation();
  const { agents, resolveName } = useRemoteAgents();

  const resolvedAgentId = selectedAgentId || 'general';
  const selectedAgent = agents.find((a) => a.id === resolvedAgentId)
    ?? getCachedAgent(resolvedAgentId)
    ?? agents.find((a) => a.isDefault);
  const branding = selectedAgent ? getAgentVisualBranding(selectedAgent.id, selectedAgent.config) : null;
  const displayName = selectedAgent
    ? resolveName(selectedAgent.config.title)
    : t('chat.yiAssistant');

  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      className={cn(
        'flex items-center gap-1.5 rounded-full px-4 py-2',
        'bg-muted/50 hover:bg-muted',
        'text-sm font-medium text-foreground',
        'transition-colors duration-150',
        'border border-border/50'
      )}
    >
      {selectedAgent && branding ? (
        <span
          className="w-5 h-5 rounded-full flex items-center justify-center shrink-0"
          style={{ backgroundColor: `${branding.color}20` }}
        >
          {selectedAgent.config.iconName ? (
            <DynamicIcon name={selectedAgent.config.iconName} size={14} color={branding.color} />
          ) : (
            <DynamicIcon fallback={branding.icon} size={14} color={branding.color} />
          )}
        </span>
      ) : (
        <span className="w-5 h-5 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
          <ChatCircleDots size={14} weight="regular" className="text-primary" />
        </span>
      )}
      <span>{displayName}</span>
      <CaretDown size={14} className="text-muted-foreground ml-0.5" />
    </Button>
  );
}
