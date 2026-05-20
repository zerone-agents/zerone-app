'use client';

import { X, SpinnerGap } from '@/components/ui/icon';
import { DynamicIcon } from '@/components/ui/dynamic-icon';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { useRemoteAgents } from '@/hooks/useRemoteAgents';
import { useAgentActivationStates } from '@/hooks/useAgentActivationStates';
import { getAgentVisualBranding } from '@/lib/agent-branding';
import { cn } from '@/lib/utils';
import type { RemoteAgent, LocalizedName } from '@/types';

interface AgentSelectorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectAgent: (agentId: string | null) => void;
}

export function AgentSelectorDialog({
  open,
  onOpenChange,
  onSelectAgent,
}: AgentSelectorDialogProps) {
  const { agents, loading, resolveName } = useRemoteAgents();
  const { activationStates } = useAgentActivationStates();

  const availableAgents = agents.filter((a) => a.enabled && activationStates[a.id]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px] p-0 gap-0 overflow-hidden [&>button]:hidden">
        <DialogHeader className="px-6 pt-6 pb-4">
          <div className="flex items-center justify-between">
            <DialogTitle className="text-xl font-semibold text-foreground">
              开始新会话
            </DialogTitle>
            <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" onClick={() => onOpenChange(false)}>
              <X size={18} />
            </Button>
          </div>
          <DialogDescription className="text-muted-foreground text-sm mt-2">
            选择一个智能体开始对话。
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 pb-6 max-h-[400px] overflow-y-auto">
          {loading && availableAgents.length === 0 && (
            <div className="flex items-center justify-center py-12">
              <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
            </div>
          )}

          <div className="grid grid-cols-1 gap-2">
            {availableAgents.map((agent) => (
              <AgentOption
                key={agent.id}
                agent={agent}
                resolveName={resolveName}
                onClick={() => onSelectAgent(agent.id)}
              />
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Agent Option ──

interface AgentOptionProps {
  agent: RemoteAgent;
  resolveName: (name: LocalizedName) => string;
  onClick: () => void;
}

function AgentOption({ agent, resolveName, onClick }: AgentOptionProps) {
  const branding = getAgentVisualBranding(agent.id, agent.config);
  const title = resolveName(agent.config.title);
  const description = resolveName(agent.config.description);
  const skills = agent.config.defaultSkills ?? [];

  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      className={cn(
        'w-full flex items-start gap-4 p-4 rounded-xl h-auto',
        'hover:bg-accent/50 focus:bg-accent/50',
        'text-left justify-start'
      )}
    >
      <div
        className="shrink-0 w-12 h-12 rounded-full flex items-center justify-center overflow-hidden"
        style={{ backgroundColor: branding.bg }}
      >
        <DynamicIcon name={agent.config.iconName} fallback={branding.icon} size={24} color={branding.color} />
      </div>
      <div className="flex-1 min-w-0 pt-0.5">
        <h3 className="font-semibold text-foreground text-base leading-tight">{title}</h3>
        <p className="text-muted-foreground text-sm mt-1 leading-relaxed line-clamp-2">{description}</p>
        {skills.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-2">
            {skills.map((skill) => (
              <span key={skill} className="inline-block rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                {skill}
              </span>
            ))}
          </div>
        )}
      </div>
    </Button>
  );
}
