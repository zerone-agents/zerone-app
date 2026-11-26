'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

function findTextRanges(
  content: string,
  query: string,
): Array<{ from: number; to: number }> {
  if (!query) return [];
  const source = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const expression = new RegExp(source, 'giu');
  return Array.from(content.matchAll(expression))
    .filter((match) => match.index !== undefined && Boolean(match[0]))
    .map((match) => ({ from: match.index!, to: match.index! + match[0].length }));
}

export function useFileSearch(content: string) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  // CodeMirror normalizes all line separators before assigning document offsets.
  const ranges = useMemo(() => findTextRanges(content.replace(/\r\n?|\n/g, '\n'), query), [content, query]);

  const currentIndex = ranges.length ? Math.min(index, ranges.length - 1) : 0;

  const move = (direction: 1 | -1) => {
    setIndex((current) => ranges.length ? (current + direction + ranges.length) % ranges.length : 0);
  };
  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const reset = useCallback(() => {
    setOpen(false);
    setQuery('');
    setIndex(0);
  }, []);

  return {
    open, setOpen, query, setQuery, index: currentIndex, ranges, move, close, reset,
  };
}

export function useFileSearchShortcut(enabled: boolean, onOpen: () => void, blocked = false) {
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLocaleLowerCase() !== 'f') return;
      if (document.body.dataset.searchSurface !== 'file') return;
      if (blocked) {
        event.preventDefault();
        return;
      }
      if (!enabled) return;
      event.preventDefault();
      onOpen();
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  }, [blocked, enabled, onOpen]);
}
