import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { mergeLiveMessages, mergeSessionHistory } from '../../lib/live-stream/reconcile-cache';
import { addPendingUserMessage, clearAllSessionCache } from '../../lib/session-cache';
import type { Message } from '../../types';

const createdAt = '2026-12-03T10:00:00.000Z';
function message(id: string, role: Message['role'], content: string): Message {
  return { id, session_id: 'session', role, content, created_at: createdAt };
}

function projection(id: string, recordIds: string[], content = id): Message {
  return { ...message(id, 'assistant', content), sources: recordIds.map(recordId => ({
    sessionId: 'sdk-session', branchId: 'main', messageId: `message-${recordId}`, recordId,
  })) };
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

test('an inline compact group replaces its cached split projections in place by complete source identity', () => {
  const user = message('u', 'user', 'Continue');
  const before = projection('group-before', ['assistant', 'tool']);
  const compact = projection('summary', ['summary'], '[{"type":"compact","phase":"end"}]');
  const final = projection('final', ['final']);
  const next = message('next-user', 'user', 'Next question');
  const grouped = projection('group-complete', ['assistant', 'tool', 'summary', 'final']);
  const merged = mergeLiveMessages([user, before, compact, final, next], [grouped]);
  assert.deepEqual(merged, [user, grouped, next]);
  assert.deepEqual(mergeLiveMessages(merged, [grouped]), merged, 'repeated handoff is idempotent');
});

test('successively larger history and generation groups replace only fully covered earlier groups', () => {
  const user = message('u', 'user', 'Continue');
  const first = projection('assistant', ['assistant']);
  const compact = projection('summary', ['summary']);
  const final = projection('final', ['final']);
  const page = projection('page-group', ['assistant', 'tool']);
  const complete = projection('generation-group', ['assistant', 'tool', 'summary', 'final']);
  const streamed = message('temp-stream', 'assistant', 'Current live draft');
  const cached = mergeLiveMessages([user, first, compact, final, streamed], [user, page, compact, final]);
  assert.deepEqual(cached, [user, page, compact, final, streamed]);
  assert.deepEqual(mergeLiveMessages(cached, [user, complete]), [user, complete, streamed]);
});

test('a late partial group or single compact record cannot split an already complete projection again', () => {
  const user = message('u', 'user', 'Continue');
  const complete = projection('complete', ['assistant', 'tool', 'summary', 'final']);
  const partial = projection('partial', ['assistant', 'tool']);
  const compact = projection('summary', ['summary']);
  const next = message('next-user', 'user', 'Next question');
  const previous = [user, complete, next];
  assert.deepEqual(mergeLiveMessages(previous, [user, partial, compact]), previous);
  const sameCoverage = { ...complete, id: 'authoritative', content: 'Updated presentation' };
  assert.deepEqual(mergeLiveMessages(previous, [sameCoverage]), [user, sameCoverage, next]);
});

test('projection coverage requires exact session, branch, message and record identity and preserves drafts', () => {
  const grouped = projection('group', ['assistant', 'summary']);
  const single = projection('summary', ['summary'], grouped.content);
  const partial = projection('partial', ['assistant', 'not-covered'], grouped.content);
  const ordinary = { ...single, id: 'ordinary', role: 'user' as const };
  const draft = { ...single, id: 'temp-stream' };
  const unsourced = message('stream-draft', 'assistant', grouped.content);
  const otherAppSession = { ...single, id: 'other-app-session', session_id: 'other' };
  const mismatches = ['sessionId', 'branchId', 'messageId', 'recordId'].map(field => ({
    ...single, id: `different-${field}`, sources: single.sources!.map(source => ({ ...source, [field]: 'different' })),
  }));
  const preserved = [partial, ordinary, unsourced, otherAppSession, ...mismatches];
  assert.deepEqual(mergeLiveMessages([single, ...preserved, draft], [grouped]), [grouped, ...preserved, draft]);
  assert.deepEqual(mergeLiveMessages([grouped], [...preserved, draft]), [grouped, ...preserved, draft]);
});

for (const sdkRecords of [['assistant'], ['assistant', 'tool', 'final']]) {
  test(`a failed compact replaces its legacy standalone row and SDK projection (${sdkRecords.length} sources)`, () => {
    const user = message('u', 'user', 'Continue');
    const work = projection('old-work', sdkRecords);
    const failure = message('event:failed', 'assistant', '[{"type":"compact","phase":"failed","error":"400"}]');
    const grouped = { ...projection('work-with-failure', sdkRecords), runtimeEventIds: [failure.id] };
    const next = message('next', 'user', 'Next question');
    const merged = mergeLiveMessages([user, work, failure, next], [grouped]);
    assert.deepEqual(merged, [user, grouped, next]);
    assert.deepEqual(mergeLiveMessages(merged, [grouped]), merged, 'repeated grouped handoff is idempotent');
    assert.deepEqual(mergeLiveMessages(merged, [work, failure]), merged,
      'a delayed SDK-only group and legacy failure row cannot split the work again');
    assert.deepEqual(mergeLiveMessages(merged, [{ ...failure, runtimeEventIds: [failure.id] }]), merged,
      'a late standalone event with explicit runtime identity is covered too');
  });
}

test('runtime coverage grows across failed attempts and equal coverage accepts authoritative updates', () => {
  const first = { ...projection('work-first-failure', ['assistant']), runtimeEventIds: ['event:one'] };
  const second = message('event:two', 'assistant', '[{"type":"compact","phase":"failed"}]');
  const complete = { ...projection('work-both-failures', ['assistant']), runtimeEventIds: ['event:one', 'event:two'] };
  assert.deepEqual(mergeLiveMessages([first, second], [complete]), [complete]);
  assert.deepEqual(mergeLiveMessages([complete], [first, second]), [complete]);
  const refreshed = { ...complete, id: 'refreshed', content: 'Authoritative content' };
  assert.deepEqual(mergeLiveMessages([complete], [refreshed]), [refreshed]);
});

test('runtime coverage is exact, namespaced, session-local and does not consume errors or drafts', () => {
  const grouped = { ...projection('work', ['event:failed']), runtimeEventIds: ['event:failed'] };
  const covered = message('event:failed', 'assistant', '[{"type":"compact","phase":"failed"}]');
  const otherSession = { ...message('event:other-session', 'assistant', covered.content),
    session_id: 'other', runtimeEventIds: [covered.id] };
  const error = { ...message('runtime-error', 'error', 'Error'), runtimeEventIds: [covered.id] };
  const user = { ...message('runtime-user', 'user', 'User'), runtimeEventIds: [covered.id] };
  const draft = { ...message('temp-runtime', 'assistant', covered.content), runtimeEventIds: [covered.id] };
  const differentEvent = { ...message('event:different', 'assistant', covered.content), runtimeEventIds: ['event:different'] };
  const preserved = [otherSession, error, user, differentEvent, draft];
  assert.deepEqual(mergeLiveMessages([covered, ...preserved], [grouped]), [grouped, ...preserved]);
  assert.deepEqual(mergeLiveMessages([grouped], preserved), [grouped, ...preserved]);
  const sdkOnly = projection('sdk-only', ['event:failed', 'other-record']);
  assert.deepEqual(mergeLiveMessages([covered], [sdkOnly]), [covered, sdkOnly],
    'a matching record ID string is not a runtime event identity');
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
