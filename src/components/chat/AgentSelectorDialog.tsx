'use client';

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
import { agents } from '@/lib/agent-catalog';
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

        <div className="px-6 pb-6 space-y-1 max-h-[400px] overflow-y-auto">
          {/* Default Yi-One Assistant */}
          <AgentOption
            agentId={null}
            title={t('chat.yiAssistant')}
            description="适用于日常任务的通用助手，可用于写作、规划、调研、总结、问答和轻量生产力工作。"
            icon={<YiOneIcon />}
            onClick={() => onSelectAgent(null)}
          />

          {/* Agent list */}
          {agents.map((agent) => {
            const AgentIconComp = agent.icon;
            return (
              <AgentOption
                key={agent.id}
                agentId={agent.id}
                title={t(agent.titleKey)}
                description={t(agent.descKey)}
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
      </DialogContent>
    </Dialog>
  );
}

interface AgentOptionProps {
  agentId: string | null;
  title: string;
  description: string;
  icon: React.ReactNode;
  onClick: () => void;
}

function AgentOption({ title, description, icon, onClick }: AgentOptionProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full flex items-start gap-4 p-4 rounded-xl',
        'transition-colors duration-150',
        'hover:bg-accent/50 focus:bg-accent/50',
        'text-left group'
      )}
    >
      <div className="shrink-0 w-12 h-12 rounded-full bg-muted flex items-center justify-center overflow-hidden">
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
    </button>
  );
}

function YiOneIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
      <path
        d="M12 3C7.03 3 3 6.58 3 11c0 2.13.98 4.04 2.54 5.42L4.5 21l4.92-1.73C10.38 19.42 11.17 19.5 12 19.5c4.97 0 9-3.58 9-8.5S16.97 3 12 3z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="8.5" cy="11" r="1.2" fill="currentColor" />
      <circle cx="12" cy="11" r="1.2" fill="currentColor" />
      <circle cx="15.5" cy="11" r="1.2" fill="currentColor" />
    </svg>
  );
}
