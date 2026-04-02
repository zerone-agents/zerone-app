import { useRef, useState, useCallback, useEffect, useMemo } from 'react';
import type { PopoverItem, PopoverMode } from '@/types';
import { filterItems } from '@/lib/message-input-logic';

export interface UsePopoverStateReturn {
  popoverMode: PopoverMode;
  setPopoverMode: (mode: PopoverMode) => void;
  popoverItems: PopoverItem[];
  setPopoverItems: (items: PopoverItem[]) => void;
  popoverFilter: string;
  setPopoverFilter: (filter: string) => void;
  selectedIndex: number;
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>;
  triggerPos: number | null;
  setTriggerPos: (pos: number | null) => void;
  filteredItems: PopoverItem[];
  allDisplayedItems: PopoverItem[];
  aiSuggestions: PopoverItem[];
  aiSearchLoading: boolean;
  closePopover: () => void;
  popoverRef: React.RefObject<HTMLDivElement | null>;
}

export function usePopoverState(_modelName?: string): UsePopoverStateReturn {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [popoverMode, setPopoverMode] = useState<PopoverMode>(null);
  const [popoverItems, setPopoverItems] = useState<PopoverItem[]>([]);
  const [popoverFilter, setPopoverFilter] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [triggerPos, setTriggerPos] = useState<number | null>(null);
  const [rawAiSuggestions, setRawAiSuggestions] = useState<PopoverItem[]>([]);
  const [rawAiSearchLoading, setRawAiSearchLoading] = useState(false);
  const aiSearchAbortRef = useRef<AbortController | null>(null);
  const aiSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const closePopover = useCallback(() => {
    setPopoverMode(null);
    setPopoverItems([]);
    setPopoverFilter('');
    setSelectedIndex(0);
    setTriggerPos(null);
    setRawAiSuggestions([]);
    setRawAiSearchLoading(false);
    if (aiSearchTimerRef.current) {
      clearTimeout(aiSearchTimerRef.current);
      aiSearchTimerRef.current = null;
    }
    if (aiSearchAbortRef.current) {
      aiSearchAbortRef.current.abort();
      aiSearchAbortRef.current = null;
    }
  }, []);

  const filteredItems = useMemo(() =>
    filterItems(popoverItems, popoverFilter),
  [popoverItems, popoverFilter]);

  const nonBuiltInFilteredCount = filteredItems.filter(i => !i.builtIn).length;
  const shouldSearch = popoverMode === 'skill' && popoverFilter.length >= 2 && nonBuiltInFilteredCount < 2;

  const aiSuggestions = useMemo(() => shouldSearch ? rawAiSuggestions : [], [shouldSearch, rawAiSuggestions]);
  const aiSearchLoading = shouldSearch ? rawAiSearchLoading : false;

  useEffect(() => {
    if (!shouldSearch) {
      if (aiSearchTimerRef.current) {
        clearTimeout(aiSearchTimerRef.current);
        aiSearchTimerRef.current = null;
      }
      if (aiSearchAbortRef.current) {
        aiSearchAbortRef.current.abort();
        aiSearchAbortRef.current = null;
      }
      return;
    }

    if (aiSearchTimerRef.current) {
      clearTimeout(aiSearchTimerRef.current);
    }
    if (aiSearchAbortRef.current) {
      aiSearchAbortRef.current.abort();
    }

    const loadingFrame = requestAnimationFrame(() => {
      setRawAiSearchLoading(true);
    });

    aiSearchTimerRef.current = setTimeout(() => {
      setRawAiSearchLoading(false);
    }, 500);

    return () => {
      cancelAnimationFrame(loadingFrame);
      if (aiSearchTimerRef.current) {
        clearTimeout(aiSearchTimerRef.current);
        aiSearchTimerRef.current = null;
      }
    };
  }, [shouldSearch]);

  const allDisplayedItems = useMemo(
    () => [...filteredItems, ...aiSuggestions],
    [filteredItems, aiSuggestions],
  );

  useEffect(() => {
    if (!popoverMode) return;
    const handler = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        closePopover();
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [popoverMode, closePopover]);

  return {
    popoverMode,
    setPopoverMode,
    popoverItems,
    setPopoverItems,
    popoverFilter,
    setPopoverFilter,
    selectedIndex,
    setSelectedIndex,
    triggerPos,
    setTriggerPos,
    filteredItems,
    allDisplayedItems,
    aiSuggestions,
    aiSearchLoading,
    closePopover,
    popoverRef,
  };
}
