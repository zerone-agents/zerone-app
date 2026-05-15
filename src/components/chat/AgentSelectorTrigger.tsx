'use client';

import Image from 'next/image';
import { useTranslation } from '@/hooks/useTranslation';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { getAgentBranding } from '@/lib/agent-branding';
import { getCachedAgent, getCachedAgentByBackendId } from '@/lib/remote-agents';
import { getBackendIdForAgent } from '@/lib/quick-tasks';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { CaretDown } from '@/components/ui/icon';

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
              <branding.icon c={branding.color} />
            </span>
          )}
        </span>
      ) : (
        <span className="w-5 h-5 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" className="text-primary">
            <path
              d="M12 3C7.03 3 3 6.58 3 11c0 2.13.98 4.04 2.54 5.42L4.5 21l4.92-1.73C10.38 19.42 11.17 19.5 12 19.5c4.97 0 9-3.58 9-8.5S16.97 3 12 3z"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="8.5" cy="11" r="1" fill="currentColor" />
            <circle cx="12" cy="11" r="1" fill="currentColor" />
            <circle cx="15.5" cy="11" r="1" fill="currentColor" />
          </svg>
        </span>
      )}
      <span>{displayName}</span>
      <CaretDown size={14} className="text-muted-foreground ml-0.5" />
    </Button>
  );
}
