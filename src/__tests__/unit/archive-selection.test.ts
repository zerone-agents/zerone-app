import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  reconcileArchivedSelection,
  reconcileBulkDeletion,
  selectAllArchivedSessions,
  toggleArchiveSelection,
} from '../../lib/archive-selection';
import type { ChatSession } from '../../types';

function session(id: string): ChatSession {
  return {
    id,
    title: `Session ${id}`,
    created_at: '2026-07-17T00:00:00.000Z',
    updated_at: '2026-07-17T00:00:00.000Z',
    model: 'test-model',
    model_selection_id: '',
    system_prompt: '',
    working_directory: '',
    sdk_session_id: '',
    project_name: '',
    status: 'archived',
    provider_name: '',
    provider_id: '',
    sdk_cwd: '',
    runtime_status: '',
    runtime_updated_at: '',
    runtime_error: '',
    workspace_directory: '',
    is_user_bound: false,
  };
}

test('adds an unselected archive session without mutating the current selection', () => {
  const selected = new Set(['a']);

  const updated = toggleArchiveSelection(selected, 'b');

  assert.deepEqual([...updated], ['a', 'b']);
  assert.deepEqual([...selected], ['a']);
});

test('removes an already selected archive session', () => {
  assert.deepEqual([...toggleArchiveSelection(new Set(['a', 'b']), 'a')], ['b']);
});

test('selects all loaded archive sessions', () => {
  assert.deepEqual([...selectAllArchivedSessions([session('a'), session('b')])], ['a', 'b']);
});

test('removes selections that are no longer in the latest archived session list', () => {
  const selected = new Set(['archived', 'now-active']);

  const reconciled = reconcileArchivedSelection(selected, [session('archived')]);

  assert.deepEqual([...reconciled], ['archived']);
  assert.deepEqual([...selected], ['archived', 'now-active']);
});

test('keeps failed IDs selected after partial deletion', () => {
  assert.deepEqual([...reconcileBulkDeletion(new Set(['a', 'b']), new Set(['a']))], ['b']);
});
