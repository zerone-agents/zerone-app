'use client';

import { useEffect, useRef } from 'react';
import { CaretDown, CaretUp, X } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';

interface SearchFindBarProps {
  query: string;
  onQueryChange: (query: string) => void;
  current: number;
  total: number;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
  inline?: boolean;
  sourceSearch?: boolean;
}

export function SearchFindBar({
  query,
  onQueryChange,
  current,
  total,
  onPrevious,
  onNext,
  onClose,
  inline = false,
  sourceSearch = false,
}: SearchFindBarProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  return (
    <div className={cn(
      'z-30 flex items-center gap-1 bg-background/95 p-1',
      inline
        ? 'relative shrink-0 border-y px-2'
        : 'absolute right-3 top-3 rounded-lg border shadow-lg backdrop-blur',
    )}>
      {sourceSearch && <span className="shrink-0 text-xs text-muted-foreground">{t('search.find.readOnlySource')}</span>}
      <Input
        ref={inputRef}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder={t('search.find.placeholder')}
        className={cn(
          'h-7 border-0 text-xs shadow-none focus-visible:ring-0',
          inline ? 'min-w-0 flex-1' : 'w-52',
        )}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (event.shiftKey) onPrevious();
            else onNext();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          }
        }}
      />
      <span className="min-w-14 text-center text-[11px] tabular-nums text-muted-foreground">
        {query ? t('search.position', { current: total ? current + 1 : 0, total }) : '—'}
      </span>
      <Button type="button" variant="ghost" size="icon-xs" onClick={onPrevious} disabled={!total} aria-label={t('search.previous')}>
        <CaretUp size={13} />
      </Button>
      <Button type="button" variant="ghost" size="icon-xs" onClick={onNext} disabled={!total} aria-label={t('search.next')}>
        <CaretDown size={13} />
      </Button>
      <Button type="button" variant="ghost" size="icon-xs" onClick={onClose} aria-label={t('search.close')}>
        <X size={13} />
      </Button>
    </div>
  );
}
