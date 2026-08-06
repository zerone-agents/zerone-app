'use client';

import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

interface ConversationSelectorSlotProps {
  ready: boolean;
  children?: ReactNode;
  widthClassName?: string;
}

export function ConversationSelectorSlot({
  ready,
  children,
  widthClassName,
}: ConversationSelectorSlotProps) {
  if (ready) return <>{children}</>;

  return (
    <span
      data-conversation-selector-loading="true"
      className={cn('h-7 animate-pulse rounded-md bg-muted', widthClassName ?? 'w-16')}
      aria-hidden="true"
    />
  );
}
