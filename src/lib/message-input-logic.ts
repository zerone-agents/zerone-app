/**
 * Pure algorithm functions for MessageInput behavior.
 *
 * These functions contain no React dependencies — they are plain TypeScript
 * and can be tested directly without any framework setup.
 */

import type { PopoverItem, PopoverMode, CliBadge } from '@/types';

// ─── Result types ────────────────────────────────────────────────

export interface InsertResult {
  action: 'set_badge' | 'insert_file_mention';
  badge?: { command: string; label: string; description: string };
  newInputValue?: string;
}

export type KeyAction =
  | { type: 'popover_navigate'; direction: 'up' | 'down' }
  | { type: 'popover_select' }
  | { type: 'close_popover' }
  | { type: 'remove_cli_badge' }
  | { type: 'passthrough' };

// ─── Functions ───────────────────────────────────────────────────

/**
 * Detects popover trigger from input text and cursor position.
 * Used by handleInputChange in useSlashCommands.
 */
export function detectPopoverTrigger(
  text: string,
  cursorPos: number,
): { mode: PopoverMode; filter: string; triggerPos: number } | null {
  const beforeCursor = text.slice(0, cursorPos);

  // Check for @ trigger
  const atMatch = beforeCursor.match(/@([^\s@]*)$/);
  if (atMatch) {
    return {
      mode: 'file',
      filter: atMatch[1],
      triggerPos: cursorPos - atMatch[0].length,
    };
  }

  const slashMatch = beforeCursor.match(/(^|\s)\/([^\s]*)$/);
  if (slashMatch) {
    return {
      mode: 'skill',
      filter: slashMatch[2],
      triggerPos: cursorPos - slashMatch[2].length - 1,
    };
  }

  return null;
}

/**
 * Filters popover items by substring match on label or description.
 * Used by the filteredItems useMemo in usePopoverState.
 */
export function filterItems(items: PopoverItem[], filter: string): PopoverItem[] {
  const q = filter.toLowerCase();
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      (item.description || '').toLowerCase().includes(q),
  );
}

/**
 * Determines what happens when an item is selected from the popover.
 * Used by insertItem in useSlashCommands.
 */
export function resolveItemSelection(
  item: PopoverItem,
  popoverMode: PopoverMode,
  triggerPos: number,
  inputValue: string,
  popoverFilter: string,
): InsertResult {
  if (popoverMode === 'skill') {
    return {
      action: 'set_badge',
      badge: {
        command: item.value,
        label: item.label,
        description: item.description || '',
      },
    };
  }

  // File mention: insert into text
  const before = inputValue.slice(0, triggerPos);
  const cursorEnd = triggerPos + popoverFilter.length + 1;
  const after = inputValue.slice(cursorEnd);
  const insertText = `@${item.value} `;
  return {
    action: 'insert_file_mention',
    newInputValue: before + insertText + after,
  };
}

/**
 * ArrowDown/ArrowUp index cycling logic.
 * Used by handleKeyDown popover navigation in MessageInput.
 */
export function cycleIndex(current: number, direction: 'up' | 'down', length: number): number {
  if (direction === 'down') return (current + 1) % length;
  return (current - 1 + length) % length;
}

/**
 * Submit gating logic — determines whether submit is enabled.
 * Used by FileAwareSubmitButton disabled logic.
 */
export function isSubmitEnabled(opts: {
  inputValue: string;
  hasBadge: boolean;
  hasFiles: boolean;
  isStreaming: boolean;
  disabled: boolean;
}): boolean {
  if (opts.disabled) return false;
  if (opts.isStreaming) return true; // streaming = stop button
  return !!(opts.inputValue.trim() || opts.hasBadge || opts.hasFiles);
}

/**
 * Keyboard dispatch logic — determines what action to take for a given key.
 * Used by handleKeyDown in MessageInput.
 */
export function resolveKeyAction(
  key: string,
  state: {
    popoverMode: PopoverMode;
    popoverHasItems: boolean;
    inputValue: string;
    hasCliBadge: boolean;
  },
): KeyAction {
  // Popover navigation (file mode)
  if (state.popoverMode && state.popoverHasItems) {
    if (key === 'ArrowDown') return { type: 'popover_navigate', direction: 'down' };
    if (key === 'ArrowUp') return { type: 'popover_navigate', direction: 'up' };
    if (key === 'Enter' || key === 'Tab') return { type: 'popover_select' };
    if (key === 'Escape') return { type: 'close_popover' };
  }

  return { type: 'passthrough' };
}

/**
 * CLI badge system prompt append generation.
 * Used by handleSubmit in MessageInput.
 */
export function buildBadgeAppend(badge: CliBadge | null): string | undefined {
  if (!badge) return undefined;
  return `The user wants to use the skill "${badge.name}" for this task.`;
}

/**
 * Determines whether submitting during streaming should immediately steer
 * the newly queued message.
 */
export function shouldSteerOnSubmit(opts: {
  isStreaming: boolean;
  autoSteerQueue: boolean;
  queueOnlyModifier?: boolean;
}): boolean {
  if (!opts.isStreaming) return false;
  if (opts.queueOnlyModifier) return false;
  return opts.autoSteerQueue;
}

/**
 * Detects whether a popover item is an action command (not a skill).
 * Returns the action name if it is, or null for regular skills/files.
 * Used by insertItem in useSkillsPopover to intercept action commands.
 */
export function resolveActionCommand(item: PopoverItem): 'compact' | 'undo' | null {
  if (item.action === 'compact') return 'compact';
  if (item.action === 'undo') return 'undo';
  return null;
}
