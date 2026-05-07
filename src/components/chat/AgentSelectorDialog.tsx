'use client';

import { useState, useEffect, useCallback, startTransition } from 'react';
import { X } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { useTranslation } from '@/hooks/useTranslation';
import { useAgentRegistry } from '@/hooks/useAgentRegistry';
import { remoteConfigToAgentData } from '@/lib/agent-catalog';
import { cn } from '@/lib/utils';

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
  const { t } = useTranslation();
  const { agents: remoteAgents } = useAgentRegistry();
  const agents = remoteAgents.map(remoteConfigToAgentData);
  const [activatedAgents, setActivatedAgents] = useState<Set<string>>(new Set());

  const fetchAgentStates = useCallback(async () => {
    try {
      const res = await fetch('/api/agents/states');
      if (res.ok) {
        const data = await res.json();
        const states = data.states as Record<string, boolean>;
        const activated = new Set<string>();
        for (const [agentId, isActive] of Object.entries(states)) {
          if (isActive) {
            activated.add(agentId);
          }
        }
        startTransition(() => {
          setActivatedAgents(activated);
        });
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (open) {
      fetchAgentStates();
    }
  }, [open, fetchAgentStates]);

  const availableAgents = agents.filter((agent) => activatedAgents.has(agent.id));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-[480px] p-0 gap-0 overflow-hidden [&>button]:hidden"
      >
        <DialogHeader className="px-6 pt-6 pb-4">
          <div className="flex items-center justify-between">
            <DialogTitle className="text-xl font-semibold text-foreground">
              开始新会话
            </DialogTitle>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 rounded-full"
              onClick={() => onOpenChange(false)}
            >
              <X size={18} />
            </Button>
          </div>
          <DialogDescription className="text-muted-foreground text-sm mt-2">
            选择一个智能体开始对话。已有的会话将直接打开。
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 pb-6 max-h-[400px] overflow-y-auto">
          {/* Agent list */}
          <div className="grid grid-cols-1 gap-2">
            {availableAgents.map((agent) => {
              const AgentIconComp = agent.icon;
              return (
                <AgentOption
                  key={agent.id}
                  agentId={agent.id}
                  title={t(agent.titleKey)}
                  description={t(agent.descKey)}
                  iconBg={agent.iconBg}
                  icon={
                    <span style={{ color: agent.iconColor }}>
                      <AgentIconComp c="currentColor" />
                    </span>
                  }
                  onClick={() => onSelectAgent(agent.id)}
                />
              );
            })}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface AgentOptionProps {
  agentId: string | null;
  title: string;
  description: string;
  icon: React.ReactNode;
  iconBg?: string;
  onClick: () => void;
}

function AgentOption({ title, description, icon, iconBg, onClick }: AgentOptionProps) {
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
        style={{ backgroundColor: iconBg || 'hsl(var(--muted))' }}
      >
        {icon}
      </div>
      <div className="flex-1 min-w-0 pt-0.5">
        <h3 className="font-semibold text-foreground text-base leading-tight">
          {title}
        </h3>
        <p className="text-muted-foreground text-sm mt-1 leading-relaxed line-clamp-2">
          {description}
        </p>
      </div>
    </Button>
  );
}


