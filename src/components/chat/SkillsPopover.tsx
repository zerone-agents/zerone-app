'use client';

import { useCallback } from 'react';
import { At, Brain, GlobeSimple, Lightning } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { useAppRouter } from '@/hooks/useAppRouter';
import type { TranslationKey } from '@/i18n';
import type { PopoverItem, PopoverMode } from '@/types';
import {
  CommandList,
  CommandListSearch,
  CommandListItems,
  CommandListItem,
  CommandListGroup,
  CommandListFooter,
  CommandListFooterAction,
} from '@/components/patterns';

export type { PopoverItem, PopoverMode } from '@/types';

interface SkillsPopoverProps {
  popoverMode: PopoverMode;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  filteredItems: PopoverItem[];
  selectedIndex: number;
  popoverFilter: string;
  inputValue: string;
  triggerPos: number | null;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onInsertItem: (item: PopoverItem) => void;
  onSetSelectedIndex: (index: number) => void;
  onSetPopoverFilter: (filter: string) => void;
  onSetInputValue: (value: string) => void;
  onClosePopover: () => void;
  onFocusTextarea: () => void;
}

export function SkillsPopover({
  popoverMode,
  popoverRef,
  filteredItems,
  selectedIndex,
  popoverFilter,
  inputValue,
  triggerPos,
  searchInputRef,
  onInsertItem,
  onSetSelectedIndex,
  onSetPopoverFilter,
  onSetInputValue,
  onClosePopover,
  onFocusTextarea,
}: SkillsPopoverProps) {
  const { t } = useTranslation();
  const router = useAppRouter();

  const handleSearchKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      onSetSelectedIndex((selectedIndex + 1) % filteredItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      onSetSelectedIndex((selectedIndex - 1 + filteredItems.length) % filteredItems.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      if (filteredItems[selectedIndex]) {
        onInsertItem(filteredItems[selectedIndex]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClosePopover();
      onFocusTextarea();
    }
  }, [selectedIndex, filteredItems, onSetSelectedIndex, onInsertItem, onClosePopover, onFocusTextarea]);

  const handleFilterChange = useCallback((val: string) => {
    onSetPopoverFilter(val);
    onSetSelectedIndex(0);
    if (triggerPos !== null) {
      const before = inputValue.slice(0, triggerPos + 1);
      onSetInputValue(before + val);
    }
  }, [triggerPos, inputValue, onSetPopoverFilter, onSetSelectedIndex, onSetInputValue]);

  const renderItem = (item: PopoverItem, idx: number) => (
    <CommandListItem
      key={`${idx}-${item.value}`}
      active={idx === selectedIndex}
      itemRef={idx === selectedIndex ? (el) => { el?.scrollIntoView({ block: 'nearest' }); } : undefined}
      onClick={() => onInsertItem(item)}
      onMouseEnter={() => onSetSelectedIndex(idx)}
    >
      {popoverMode === 'file' ? (
        <At size={16} className="shrink-0 text-muted-foreground" />
      ) : item.action ? (
        <Lightning size={16} className="shrink-0 text-muted-foreground" />
      ) : item.source === 'sdk' ? (
        <Brain size={16} className="shrink-0 text-muted-foreground" />
      ) : (
        <GlobeSimple size={16} className="shrink-0 text-muted-foreground" />
      )}
      <span className="font-mono text-xs truncate">{item.label}</span>
      {(item.descriptionKey ? t(item.descriptionKey) : item.description) && (
        <span className="text-xs text-muted-foreground truncate flex-1 text-left min-w-0">
          {item.descriptionKey ? t(item.descriptionKey) : item.description}
        </span>
      )}
    </CommandListItem>
  );

  if (!popoverMode) {
    return null;
  }
  if (filteredItems.length === 0) {
    return null;
  }

  return (
    <div ref={popoverRef}>
      <CommandList className="w-full max-w-xl">
        {popoverMode === 'skill' ? (
          <CommandListSearch
            inputRef={searchInputRef}
            value={popoverFilter}
            onChange={handleFilterChange}
            onKeyDown={handleSearchKeyDown}
          />
        ) : (
          <div className="px-3 py-2 text-xs font-medium text-muted-foreground border-b">
            Files
          </div>
        )}
        <CommandListItems className="max-h-48">
          {popoverMode === 'skill' && (() => {
            const commandItems = filteredItems.filter((item) => item.action);
            const skillItems = filteredItems.filter((item) => !item.action);
            return (
              <>
                {commandItems.length > 0 && (
                  <CommandListGroup label="Slash Commands">
                    {commandItems.map((item, i) => renderItem(item, i))}
                  </CommandListGroup>
                )}
                {skillItems.length > 0 && (
                  <CommandListGroup label="Skills" separator={commandItems.length > 0}>
                    {skillItems.map((item, i) => renderItem(item, commandItems.length + i))}
                  </CommandListGroup>
                )}
              </>
            );
          })()}
          {popoverMode === 'file' && (
            <CommandListGroup>
              {filteredItems.map((item, i) => renderItem(item, i))}
            </CommandListGroup>
          )}
        </CommandListItems>
        {popoverMode === 'skill' && (
          <CommandListFooter>
            <CommandListFooterAction onClick={() => { if (router.push('/skills')) onClosePopover(); }}>
              <Lightning size={14} />
              {t('composer.manageSkills' as TranslationKey)}
            </CommandListFooterAction>
          </CommandListFooter>
        )}
      </CommandList>
    </div>
  );
}
