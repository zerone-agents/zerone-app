import { useState, useCallback } from 'react';
import type { CliBadge } from '@/types';

export type { CliBadge } from '@/types';

export interface UseCommandBadgeReturn {
  cliBadge: CliBadge | null;
  setCliBadge: (badge: CliBadge | null) => void;
  removeCliBadge: () => void;
  hasBadge: boolean;
}

export function useCommandBadge(
  textareaRef: React.RefObject<HTMLTextAreaElement | null>,
): UseCommandBadgeReturn {
  const [cliBadge, setCliBadge] = useState<CliBadge | null>(null);

  const removeCliBadge = useCallback(() => {
    setCliBadge(null);
    setTimeout(() => textareaRef.current?.focus(), 0);
  }, [textareaRef]);

  return {
    cliBadge,
    setCliBadge,
    removeCliBadge,
    hasBadge: !!cliBadge,
  };
}
