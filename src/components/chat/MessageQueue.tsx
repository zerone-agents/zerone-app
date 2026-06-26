'use client';

import { Button } from '@/components/ui/button';
import { Hourglass, ICON_SIZE, X } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import type { QueuedMessage } from '@/types';

interface MessageQueueProps {
  queue: QueuedMessage[];
  onCancel: (id: string) => void;
}

export function MessageQueue({ queue, onCancel }: MessageQueueProps) {
  const { t } = useTranslation();

  if (queue.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className={cn(
        'px-8 pt-2 transition-all duration-200 ease-out',
        'translate-y-0 opacity-100',
      )}
    >
      <div className="mx-auto max-w-[840px] flex flex-col gap-2">
        {queue.map((msg) => (
          <div
            key={msg.id}
            className="flex items-center gap-3 rounded-lg border border-status-info-border bg-status-info-muted px-3 py-2 text-sm"
          >
            <Hourglass
              size={ICON_SIZE.md}
              className="shrink-0 text-status-info-foreground"
            />
            <span className="shrink-0 text-xs font-medium text-status-info-foreground">
              {t('chat.queue.waiting')}
            </span>
            <span
              title={msg.content}
              className="flex-1 truncate text-status-info-foreground"
            >
              {msg.content}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => onCancel(msg.id)}
              className="h-auto w-auto shrink-0 p-1 text-status-info-foreground hover:bg-status-info-border"
              aria-label={t('chat.queue.cancel')}
            >
              <X size={ICON_SIZE.sm} />
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
