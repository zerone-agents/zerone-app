'use client';

import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { ArrowBendDownRight, Hourglass, ICON_SIZE, PencilSimple, X } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import type { QueuedMessage } from '@/types';

interface MessageQueueProps {
  queue: QueuedMessage[];
  onCancel: (id: string) => void;
  onSteer: (id: string) => void;
  onEdit?: (id: string) => void;
  inline?: boolean;
}

export function MessageQueue({ queue, onCancel, onSteer, onEdit, inline }: MessageQueueProps) {
  const { t } = useTranslation();
  const editHint = useId();

  if (queue.length === 0) return null;

  return (
    <div aria-live="polite" className={cn(!inline && 'px-8')}>
      {!onEdit && <span id={editHint} className="sr-only">{t('chat.queue.editPending')}</span>}
      <div
        className={cn(
          'mx-auto w-full overflow-hidden rounded-t-lg border border-b-0 border-border bg-muted/40',
          !inline && 'max-w-[840px]',
        )}
      >
        <ul className="divide-y divide-border">
          {queue.map((msg) => (
            <li
              key={msg.id}
              className={cn(
                'flex items-center gap-3 px-2 py-0.5 text-sm',
                msg.steerOrder !== undefined && 'bg-primary/15',
              )}
            >
              <Hourglass
                size={ICON_SIZE.md}
                className="shrink-0 text-muted-foreground"
              />
              <span className="shrink-0 text-xs font-medium text-muted-foreground">
                {t('chat.queue.waiting')}
              </span>
              <span
                title={msg.content}
                className="flex-1 truncate text-foreground/80"
              >
                {msg.content}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={msg.steerOrder !== undefined}
                onClick={() => onSteer(msg.id)}
                className={cn(
                  'shrink-0',
                  msg.steerOrder !== undefined
                    && 'bg-transparent text-primary hover:bg-transparent disabled:opacity-100',
                )}
                aria-label={t('chat.queue.steer')}
              >
                <ArrowBendDownRight size={ICON_SIZE.sm} />
                {msg.steerOrder !== undefined ? t('chat.queue.steering') : t('chat.queue.steer')}
              </Button>
              <span title={!onEdit ? t('chat.queue.editPending') : undefined}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={!onEdit}
                  aria-describedby={!onEdit ? editHint : undefined}
                  onClick={() => onEdit?.(msg.id)}
                  className="shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label={t('chat.queue.edit')}
                >
                  <PencilSimple size={ICON_SIZE.sm} />
                </Button>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => onCancel(msg.id)}
                className="shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label={t('chat.queue.cancel')}
              >
                <X size={ICON_SIZE.sm} />
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
