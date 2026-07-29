'use client';

import { Button } from '@/components/ui/button';
import { ChatCircleText } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import type { QuickTask } from '@/lib/quick-tasks';
import Image from 'next/image';

interface QuickTaskCardProps {
  task: QuickTask;
  onClick: () => void;
}

export function QuickTaskCard({ task, onClick }: QuickTaskCardProps) {
  const AgentIconComp = task.icon;

  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      className={cn(
        'w-full h-auto flex flex-col items-start justify-start gap-3 px-3 py-4 rounded-xl',
        'bg-card border border-border/50',
        'transition-all duration-200',
        'hover:border-primary/30 hover:shadow-sm',
        'hover:-translate-y-0.5',
        'text-left group'
      )}
    >
      {/* Header with icon and agent name */}
      <div className="flex items-center gap-2">
        <span
          className="w-6 h-6 rounded-full flex items-center justify-center shrink-0 overflow-hidden"
          style={{ backgroundColor: task.iconBg }}
        >
          {task.iconUrl ? (
            <Image src={task.iconUrl} alt="" width={14} height={14} className="w-3.5 h-3.5 object-contain" />
          ) : (
            <span className="flex size-3.5 items-center justify-center" style={{ color: task.iconColor }}>
              <AgentIconComp size={14} weight="regular" className="block" />
            </span>
          )}
        </span>
        <span className="text-sm font-medium text-foreground">
          {task.agentName}
        </span>
      </div>

      {/* Task title */}
      <h3 className="font-semibold text-foreground text-[15px] leading-snug text-left whitespace-normal break-words line-clamp-2">
        {task.title}
      </h3>

      <p className="text-muted-foreground text-sm leading-relaxed text-left whitespace-normal break-words line-clamp-2">
        {task.description}
      </p>
    </Button>
  );
}

interface QuickTasksSectionProps {
  tasks: QuickTask[];
  onSelectTask: (task: QuickTask) => void;
  onRefresh?: () => void;
  onClose?: () => void;
  className?: string;
}

export function QuickTasksSection({
  tasks,
  onSelectTask,
  onRefresh,
  className
}: QuickTasksSectionProps) {
  const { t } = useTranslation();
  if (tasks.length === 0) return null;

  return (
    <div className={cn("w-full", className)}>
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2 text-muted-foreground">
          <ChatCircleText size={16} />
          <span className="text-sm font-medium">{t('quickTasks.sectionTitle')}</span>
        </div>
        {onRefresh && (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground" onClick={onRefresh}>
            {t('quickTasks.refresh')}
          </Button>
        )}
      </div>

      {/* Task cards - left aligned with flex wrap */}
      <div className="grid grid-cols-3 gap-3">
        {tasks.map((task) => (
          <QuickTaskCard
            key={task.id}
            task={task}
            onClick={() => onSelectTask(task)}
          />
        ))}
      </div>
    </div>
  );
}
