'use client';

import Image from 'next/image';
import { useTranslation } from '@/hooks/useTranslation';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { getAgentBranding } from '@/lib/agent-branding';
import { getCachedAgent, getCachedAgentByBackendId } from '@/lib/remote-agents';
import { getBackendIdForAgent } from '@/lib/quick-tasks';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { CaretDown, ChatCircleDots } from '@/components/ui/icon';

interface AgentSelectorTriggerProps {
  selectedAgentId: string | null;
  onClick: () => void;
}

export function AgentSelectorTrigger({ selectedAgentId, onClick }: AgentSelectorTriggerProps) {
  const { t } = useTranslation();
  const { agents, resolveName } = useRemoteAgents();

  const selectedAgent = agents.find((a) => a.id === selectedAgentId)
    ?? (selectedAgentId ? getCachedAgent(selectedAgentId) : undefined)
    ?? (selectedAgentId ? getCachedAgentByBackendId(getBackendIdForAgent(selectedAgentId) ?? -1) : undefined);
  const branding = selectedAgent ? getAgentBranding(selectedAgent.id) : null;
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
      {selectedAgentId && selectedAgent && branding ? (
        <span
          className="w-5 h-5 rounded-full flex items-center justify-center shrink-0"
          style={{ backgroundColor: `${branding.color}20` }}
        >
          {selectedAgent.config.icon ? (
            <Image src={selectedAgent.config.icon} alt="" width={14} height={14} className="w-3.5 h-3.5 object-contain" />
          ) : (
            <span className="w-3.5 h-3.5" style={{ color: branding.color }}>
              <branding.icon size={14} color={branding.color} />
            </span>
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
