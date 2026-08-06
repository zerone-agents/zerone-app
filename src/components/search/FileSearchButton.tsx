'use client';

import { useState } from 'react';
import { MagnifyingGlass } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/hooks/useTranslation';

export function FileSearchButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  const { t } = useTranslation();
  const [isMac] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.electronAPI?.versions?.platform === 'darwin';
  });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={active ? 'secondary' : 'ghost'}
          size="icon-sm"
          className={active ? 'h-7 w-7' : 'h-7 w-7 text-muted-foreground hover:text-foreground'}
          onClick={onClick}
          aria-label={t('search.inFile')}
        >
          <MagnifyingGlass size={14} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex items-center gap-2">
        <span>{t('search.inFile')}</span>
        <span className="text-muted-foreground">{isMac ? '⌘F' : 'Ctrl+F'}</span>
      </TooltipContent>
    </Tooltip>
  );
}
