import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { mergeLiveMessages, mergeSessionHistory } from '../../lib/live-stream/reconcile-cache';
import { addPendingUserMessage, clearAllSessionCache } from '../../lib/session-cache';
import type { Message } from '../../types';

const createdAt = '2026-12-03T10:00:00.000Z';
function message(id: string, role: Message['role'], content: string): Message {
  return { id, session_id: 'session', role, content, created_at: createdAt };
}

afterEach(() => clearAllSessionCache());

test('authoritative handoff inserts a compact card before the cached final reply at the same timestamp', () => {
  const user = message('u', 'user', 'Continue');
  const before = message('before', 'assistant', 'Reading files');
  const compact = message('compact', 'assistant', JSON.stringify([
    { type: 'compact', phase: 'end', compacted: true, summary: 'Earlier work' },
  ]));
  const final = message('final', 'assistant', 'Final answer');

  const incoming = [user, before, compact, final];
  const merged = mergeLiveMessages([user, before, final], incoming);

  assert.deepEqual(merged.map(item => item.id), ['u', 'before', 'compact', 'final']);
  assert.deepEqual(mergeLiveMessages(merged, incoming), merged, 'repeated handoff must keep the same order');
});

test('a partial handoff retains older pages, cached gaps and later messages at the same timestamp', () => {
  const rows = new Map(['old-user', 'old-answer', 'u', 'cached-gap', 'before', 'compact', 'final', 'next-user']
    .map(id => [id, message(id, id.endsWith('user') || id === 'u' ? 'user' : 'assistant', id)]));
  const previous = ['old-user', 'old-answer', 'u', 'cached-gap', 'before', 'final', 'next-user'].map(id => rows.get(id)!);
  const incoming = ['u', 'before', 'compact', 'final'].map(id => rows.get(id)!);

  const merged = mergeLiveMessages(previous, incoming);
  assert.deepEqual(merged.map(item => item.id),
    ['old-user', 'old-answer', 'u', 'cached-gap', 'before', 'compact', 'final', 'next-user']);
  assert.deepEqual(mergeLiveMessages(merged, incoming), merged);
});

test('a disjoint incoming page does not jump ahead of an older cached page with equal timestamps', () => {
  const previous = [message('old-user', 'user', 'Earlier'), message('old-answer', 'assistant', 'Earlier answer')];
  const incoming = [message('u', 'user', 'Continue'), message('final', 'assistant', 'New answer')];

  assert.deepEqual(mergeLiveMessages(previous, incoming).map(item => item.id),
    ['old-user', 'old-answer', 'u', 'final']);
});

test('authoritative tie order retains date and legacy rowid precedence', () => {
  const older = { ...message('older', 'user', 'Earlier'), created_at: '2026-12-03T09:00:00.000Z' };
  const newer = { ...message('newer', 'assistant', 'Later'), created_at: '2026-12-03T11:00:00.000Z' };
  assert.deepEqual(mergeLiveMessages([newer], [newer, older]).map(item => item.id), ['older', 'newer']);

  const firstRow = { ...newer, id: 'first-row', _rowid: 1 };
  const secondRow = { ...older, id: 'second-row', _rowid: 2 };
  assert.deepEqual(mergeLiveMessages([firstRow], [secondRow, firstRow]).map(item => item.id),
    ['first-row', 'second-row']);
});

test('compact handoff preserves a repeated pending question until its own durable echo arrives', () => {
  const oldUser = message('old-user', 'user', '你好');
  const oldAnswer = message('old-answer', 'assistant', 'Earlier answer');
  const user = message('u', 'user', '你好');
  const before = message('before', 'assistant', 'Reading files');
  const compact = message('compact', 'assistant', '[{"type":"compact","phase":"end"}]');
  const final = message('final', 'assistant', 'Final answer');
  const pending = {
    ...message('temp-next', 'user', '你好'),
    created_at: '2026-12-03T08:00:00.000Z',
    _optimisticBaselineUserIds: ['old-user', 'u'],
  };
  addPendingUserMessage(pending);
  const incoming = [oldUser, oldAnswer, user, before, compact, final];
  const restored = mergeSessionHistory('session', [oldUser, oldAnswer, user, before, final], incoming,
    { matchCachedUserEchoes: false });
  assert.deepEqual(restored.messages.map(item => item.id),
    ['old-user', 'old-answer', 'u', 'before', 'compact', 'final', 'temp-next']);
  assert.deepEqual(restored.acknowledgedPendingIds, []);

  const committed = mergeSessionHistory('session', restored.messages,
    [...incoming, message('next-user', 'user', '你好'), message('next-answer', 'assistant', 'Next answer')]);
  assert.deepEqual(committed.messages.map(item => item.id),
    ['old-user', 'old-answer', 'u', 'before', 'compact', 'final', 'next-user', 'next-answer']);
  assert.deepEqual(committed.acknowledgedPendingIds, ['temp-next']);
});
