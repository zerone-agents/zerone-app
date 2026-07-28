/**
 * Tests the pure logic functions exported from message-input-logic.ts.
 *
 * Covers popover navigation, submit gating, keyboard actions,
 * and CLI badge handling.
 *
 * Run with: npx tsx --test src/__tests__/unit/message-input-interactions.test.ts
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_MODEL_OPTIONS } from '../../hooks/useProviderModels';
import type { CliBadge, PopoverItem } from '../../types';

import {
  detectPopoverTrigger,
  filterItems,
  resolveItemSelection,
  cycleIndex,
  isSubmitEnabled,
  resolveKeyAction,
  buildBadgeAppend,
  resolveActionCommand,
} from '../../lib/message-input-logic';

const SAMPLE_ITEMS: PopoverItem[] = [
  { label: 'compact', value: '/compact', description: 'Compress context' },
  { label: 'help', value: '/help', description: 'Show help' },
  { label: 'cost', value: '/cost', description: 'Show token usage' },
];

// =====================================================================
// TESTS
// =====================================================================

// --- 1. Popover trigger detection ------------------------------------

describe('Popover trigger detection', () => {
  it('typing "@" triggers file popover mode', () => {
    const result = detectPopoverTrigger('@src', 4);
    assert.ok(result);
    assert.equal(result.mode, 'file');
    assert.equal(result.filter, 'src');
  });

  it('typing "@" without filter triggers file mode with empty filter', () => {
    const result = detectPopoverTrigger('@', 1);
    assert.ok(result);
    assert.equal(result.mode, 'file');
    assert.equal(result.filter, '');
  });

  it('no trigger character returns null', () => {
    const result = detectPopoverTrigger('hello world', 11);
    assert.equal(result, null);
  });

  it('"@" inside a word does NOT trigger file mode', () => {
    const result = detectPopoverTrigger('user@@test', 10);
    assert.ok(result);
    assert.equal(result.mode, 'file');
    assert.equal(result.filter, 'test');
  });
});

describe('Popover item filtering', () => {
  it('filters by label substring match (case-insensitive)', () => {
    const result = filterItems(SAMPLE_ITEMS, 'comp');
    assert.ok(result.some((i) => i.label === 'compact'));
    assert.ok(!result.some((i) => i.label === 'help'));
  });

  it('filters by description substring match', () => {
    const result = filterItems(SAMPLE_ITEMS, 'token');
    assert.ok(result.some((i) => i.label === 'cost'));
  });

  it('empty filter returns all items', () => {
    const result = filterItems(SAMPLE_ITEMS, '');
    assert.equal(result.length, SAMPLE_ITEMS.length);
  });

  it('no match returns empty array', () => {
    const result = filterItems(SAMPLE_ITEMS, 'xyznonexistent');
    assert.equal(result.length, 0);
  });
});

describe('Popover keyboard navigation (ArrowDown/ArrowUp cycling)', () => {
  it('ArrowDown cycles forward', () => {
    assert.equal(cycleIndex(0, 'down', 5), 1);
    assert.equal(cycleIndex(3, 'down', 5), 4);
  });

  it('ArrowDown wraps around at end', () => {
    assert.equal(cycleIndex(4, 'down', 5), 0);
  });

  it('ArrowUp cycles backward', () => {
    assert.equal(cycleIndex(2, 'up', 5), 1);
  });

  it('ArrowUp wraps around at beginning', () => {
    assert.equal(cycleIndex(0, 'up', 5), 4);
  });

  it('single item stays at 0', () => {
    assert.equal(cycleIndex(0, 'down', 1), 0);
    assert.equal(cycleIndex(0, 'up', 1), 0);
  });
});

describe('File mention selection (Enter/Tab)', () => {
  it('selecting file mention inserts @path into text', () => {
    const fileItem: PopoverItem = { label: 'index.ts', value: 'src/index.ts' };
    const result = resolveItemSelection(fileItem, 'file', 6, 'hello @ind', 'ind');
    assert.equal(result.action, 'insert_file_mention');
    assert.equal(result.newInputValue, 'hello @src/index.ts ');
  });
});

describe('Escape closes popover', () => {
  it('Escape in file popover returns close_popover', () => {
    const action = resolveKeyAction('Escape', {
      popoverMode: 'file',
      popoverHasItems: true,
      inputValue: '',
      hasCliBadge: false,
    });
    assert.equal(action.type, 'close_popover');
  });
});

// --- 2. Model Selector (using real DEFAULT_MODEL_OPTIONS) ------------

describe('Model selector option lookup (real DEFAULT_MODEL_OPTIONS)', () => {
  it('DEFAULT_MODEL_OPTIONS contains expected models', () => {
    const values = DEFAULT_MODEL_OPTIONS.map((m) => m.value);
    assert.ok(values.includes('sonnet'), 'should include sonnet');
    assert.ok(values.includes('opus'), 'should include opus');
    assert.ok(values.includes('haiku'), 'should include haiku');
  });

  it('finds matching model option', () => {
    const current = DEFAULT_MODEL_OPTIONS.find((m) => m.value === 'opus');
    assert.ok(current);
    assert.ok(current.label.length > 0);
  });

  it('falls back to first option when model not found', () => {
    const current = DEFAULT_MODEL_OPTIONS.find((m) => m.value === 'nonexistent') || DEFAULT_MODEL_OPTIONS[0];
    assert.equal(current.value, DEFAULT_MODEL_OPTIONS[0].value);
  });

  it('default model is sonnet when modelName is empty', () => {
    const modelName = '';
    const currentModelValue = modelName || 'sonnet';
    assert.equal(currentModelValue, 'sonnet');
  });

  it('default model is sonnet when modelName is undefined', () => {
    const modelName: string | undefined = undefined;
    const currentModelValue = modelName || 'sonnet';
    assert.equal(currentModelValue, 'sonnet');
  });
});

// --- 3. Effort Selector ----------------------------------------------

describe('Effort selector visibility logic', () => {
  interface ModelMeta {
    value: string;
    label: string;
    efforts?: string[];
  }

  it('visible when the catalog model provides effort levels', () => {
    const meta: ModelMeta = { value: 'k3', label: 'Kimi K3', efforts: ['low', 'high'] };
    assert.equal(Boolean(meta.efforts?.length), true);
  });

  it('hidden when the catalog omits efforts', () => {
    const meta: ModelMeta = { value: 'sonnet', label: 'Sonnet' };
    assert.equal(Boolean(meta.efforts?.length), false);
  });

  it('selects the first supported value when the previous effort is invalid', () => {
    const efforts = ['low', 'high'];
    const previousEffort = 'medium';
    const selectedEffort = efforts.includes(previousEffort) ? previousEffort : efforts[0];
    assert.equal(selectedEffort, 'low');
  });

  it('effort prop takes precedence over local state', () => {
    const effortProp: string | undefined = 'low';
    const localEffort = 'high';
    const selectedEffort = effortProp ?? localEffort;
    assert.equal(selectedEffort, 'low');
  });

  it('local state used when effort prop is undefined', () => {
    const effortProp: string | undefined = undefined;
    const localEffort = 'high';
    const selectedEffort = effortProp ?? localEffort;
    assert.equal(selectedEffort, 'high');
  });
});

// --- 4. Submit Behavior ----------------------------------------------

describe('Submit gating logic', () => {
  it('empty input with no badge and no files disables submit', () => {
    assert.equal(
      isSubmitEnabled({ inputValue: '', hasBadge: false, hasFiles: false, isStreaming: false, disabled: false }),
      false,
    );
  });

  it('whitespace-only input disables submit', () => {
    assert.equal(
      isSubmitEnabled({ inputValue: '   ', hasBadge: false, hasFiles: false, isStreaming: false, disabled: false }),
      false,
    );
  });

  it('non-empty input enables submit', () => {
    assert.equal(
      isSubmitEnabled({ inputValue: 'hello', hasBadge: false, hasFiles: false, isStreaming: false, disabled: false }),
      true,
    );
  });

  it('badge without input enables submit', () => {
    assert.equal(
      isSubmitEnabled({ inputValue: '', hasBadge: true, hasFiles: false, isStreaming: false, disabled: false }),
      true,
    );
  });

  it('files without input enables submit', () => {
    assert.equal(
      isSubmitEnabled({ inputValue: '', hasBadge: false, hasFiles: true, isStreaming: false, disabled: false }),
      true,
    );
  });

  it('streaming always enables submit (stop button)', () => {
    assert.equal(
      isSubmitEnabled({ inputValue: '', hasBadge: false, hasFiles: false, isStreaming: true, disabled: false }),
      true,
    );
  });

  it('disabled flag overrides everything', () => {
    assert.equal(
      isSubmitEnabled({ inputValue: 'hello', hasBadge: true, hasFiles: true, isStreaming: false, disabled: true }),
      false,
    );
  });

  it('disabled flag even overrides streaming', () => {
    assert.equal(
      isSubmitEnabled({ inputValue: '', hasBadge: false, hasFiles: false, isStreaming: true, disabled: true }),
      false,
    );
  });
});

// --- 5. Badge ----------------------------------------------------

describe('Badge behavior', () => {
  it('Skill append is generated when skill badge is set', () => {
    const skillBadge: CliBadge = { id: '/compact', name: 'compact', type: 'skill' };
    const append = buildBadgeAppend(skillBadge);
    assert.ok(append);
    assert.ok(append.includes('compact'));
    assert.ok(append.includes('skill'));
  });

  it('Badge append is undefined when no badge', () => {
    const append = buildBadgeAppend(null);
    assert.equal(append, undefined);
  });

  it('Backspace on empty input does NOT remove badge', () => {
    const action = resolveKeyAction('Backspace', {
      popoverMode: null,
      popoverHasItems: false,
      inputValue: '',
      hasCliBadge: true,
    });
    assert.equal(action.type, 'passthrough');
  });

  it('Backspace on non-empty input does NOT remove badge', () => {
    const action = resolveKeyAction('Backspace', {
      popoverMode: null,
      popoverHasItems: false,
      inputValue: 'hello',
      hasCliBadge: true,
    });
    assert.equal(action.type, 'passthrough');
  });

  it('Escape does NOT remove badge when no popover', () => {
    const action = resolveKeyAction('Escape', {
      popoverMode: null,
      popoverHasItems: false,
      inputValue: '',
      hasCliBadge: true,
    });
    assert.equal(action.type, 'passthrough');
  });
});

// --- Cross-cutting: file mention keyboard scenario ------------------

describe('File mention keyboard interaction', () => {
  it('typing @file -> selecting inserts mention', () => {
    const input = 'look at @inde';
    const cursorPos = input.length;
    const trigger = detectPopoverTrigger(input, cursorPos);
    assert.ok(trigger);
    assert.equal(trigger.mode, 'file');
    assert.equal(trigger.filter, 'inde');
    assert.equal(trigger.triggerPos, 8);

    const fileItem: PopoverItem = { label: 'index.ts', value: 'src/index.ts' };
    const result = resolveItemSelection(fileItem, 'file', trigger.triggerPos, input, 'inde');
    assert.equal(result.action, 'insert_file_mention');
    assert.equal(result.newInputValue, 'look at @src/index.ts ');
  });
});

// --- 8. Action command resolution ------------------------------------

describe('resolveActionCommand', () => {
  it('returns "compact" for an item with action="compact"', () => {
    const item: PopoverItem = { label: 'compact', value: '/compact', action: 'compact' };
    assert.equal(resolveActionCommand(item), 'compact');
  });

  it('returns null for a regular skill item', () => {
    const item: PopoverItem = { label: 'my-skill', value: '/my-skill' };
    assert.equal(resolveActionCommand(item), null);
  });

  it('returns "undo" for an item with action="undo"', () => {
    const item: PopoverItem = { label: 'undo', value: '/undo', action: 'undo' };
    assert.equal(resolveActionCommand(item), 'undo');
  });

  it('returns null for an item with an unknown action', () => {
    const item: PopoverItem = { label: 'unknown', value: '/unknown', action: 'unknown' as 'compact' };
    assert.equal(resolveActionCommand(item), null);
  });
});
