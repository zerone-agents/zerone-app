import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getSessionCache,
  setSessionCache,
  appendCachedMessages,
  addPendingUserMessage,
  getPendingUserMessages,
  clearPendingUserMessages,
  removeCachedMessage,
  subscribeCachedMessageRemoval,
  updateCachedSessionTitle,
  invalidateSessionCache,
  clearAllSessionCache,
  type CachedSession,
} from '../../lib/session-cache';
import type { Message } from '../../types';
import { acceptSessionInventory, acceptSessionSignal, clearSessionStreamStore, notifySessionReconciled } from '../../lib/session-stream-store';
import type { StreamGenerationInventory } from '../../lib/live-stream/protocol';

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg-1',
    session_id: 's1',
    role: 'user',
    content: 'hello',
    created_at: '2025-01-01 00:00:00',
    _rowid: 1,
    ...overrides,
  } as Message;
}

function makeCachedSession(overrides: Partial<CachedSession> = {}): CachedSession {
  return {
    messages: [makeMessage()],
    hasMore: false,
    sessionInfo: {
      title: 'Test',
      model: 'sonnet',
      providerId: '',
      workspaceDirectory: '/tmp',
      workingDirectory: '/tmp',
      permissionProfile: 'default',
      agentId: '',
      isUserBound: false,
    },
    cachedAt: Date.now(),
    ...overrides,
  };
}

describe('session-cache', () => {
  beforeEach(() => {
    clearAllSessionCache();
    clearSessionStreamStore();
  });

  it('writes and reads a session', () => {
    const data = makeCachedSession();
    setSessionCache('s1', data);
    const result = getSessionCache('s1');
    assert.deepEqual(result?.messages, data.messages);
    assert.equal(result?.sessionInfo.title, 'Test');
  });

  it('returns undefined for missing session', () => {
    assert.equal(getSessionCache('nonexistent'), undefined);
  });

  it('evicts oldest entry when exceeding MAX_SIZE (10)', () => {
    for (let i = 0; i < 11; i++) {
      setSessionCache(`s${i}`, makeCachedSession());
    }
    assert.equal(getSessionCache('s0'), undefined);
    assert.ok(getSessionCache('s1'), 's1 should survive (only the single oldest entry is evicted)');
    assert.ok(getSessionCache('s10'));
  });

  it('re-promotes entry to MRU on read', () => {
    for (let i = 0; i < 10; i++) {
      setSessionCache(`s${i}`, makeCachedSession());
    }
    // Touch s0 to promote it
    getSessionCache('s0');
    // Add one more — s1 should be evicted (oldest after s0 promotion)
    setSessionCache('s10', makeCachedSession());
    assert.ok(getSessionCache('s0'), 's0 should survive after promotion');
    assert.equal(getSessionCache('s1'), undefined, 's1 should be evicted');
  });

  it('appends new messages to cached session', () => {
    setSessionCache('s1', makeCachedSession({ messages: [makeMessage({ id: 'a' })] }));
    appendCachedMessages('s1', [makeMessage({ id: 'b' })]);
    const result = getSessionCache('s1');
    assert.equal(result?.messages.length, 2);
    assert.equal(result?.messages[1].id, 'b');
  });

  it('append is no-op when session not cached', () => {
    appendCachedMessages('uncached', [makeMessage()]);
    assert.equal(getSessionCache('uncached'), undefined);
  });

  it('retains pending inputs without a history cache and across cache invalidation', () => {
    const first = makeMessage({ id: 'temp-first' });
    const other = makeMessage({ id: 'temp-other', session_id: 's2' });
    addPendingUserMessage(first);
    addPendingUserMessage(other);
    assert.equal(getSessionCache('s1'), undefined);
    assert.deepEqual(getPendingUserMessages('s1'), [first]);
    setSessionCache('s1', makeCachedSession());
    invalidateSessionCache('s1');
    assert.deepEqual(getPendingUserMessages('s1'), [first]);

    removeCachedMessage('s1', first.id);
    assert.deepEqual(getPendingUserMessages('s1'), []);
    assert.deepEqual(getPendingUserMessages('s2'), [other]);
    clearPendingUserMessages('s2');
    assert.deepEqual(getPendingUserMessages('s2'), []);
  });

  it('removes rejected input by exact identity and notifies only current subscribers for that session', () => {
    setSessionCache('s1', makeCachedSession({ messages: [makeMessage(), makeMessage({ id: 'temp-rejected' })] }));
    setSessionCache('s2', makeCachedSession({ messages: [makeMessage({ id: 'temp-rejected', session_id: 's2' })] }));
    const removed: string[] = [];
    const unsubscribeOld = subscribeCachedMessageRemoval('s1', () => assert.fail('unmounted sender notified'));
    unsubscribeOld();
    const unsubscribeCurrent = subscribeCachedMessageRemoval('s1', id => removed.push(id));
    const unsubscribeOther = subscribeCachedMessageRemoval('s2', () => assert.fail('other session notified'));
    try {
      removeCachedMessage('s1', 'temp-rejected');
      assert.deepEqual(getSessionCache('s1')?.messages.map(message => message.id), ['msg-1']);
      assert.deepEqual(removed, ['temp-rejected']);
      assert.equal(getSessionCache('s2')?.messages.length, 1);
    } finally {
      unsubscribeCurrent(); unsubscribeOther();
    }
  });

  it('keeps running and unreconciled inputs across LRU pressure, then releases them after handoff', () => {
    const inventory: StreamGenerationInventory = {
      type: 'stream.generation-inventory', sessionId: 's1', inventoryRevision: 1,
      activeGeneration: { generationId: 'generation', state: 'running', startedAt: 1, headSeq: 0, persistedProof: null },
      unreconciledGenerations: [],
    };
    acceptSessionInventory(inventory);
    setSessionCache('s1', makeCachedSession());
    // Terminal data still needs to be reconciled before this cache can be evicted.
    acceptSessionInventory({ ...inventory, activeGeneration: { generationId: 'generation', state: 'terminal-awaiting-persist', startedAt: 1, headSeq: 2, persistedProof: null } });
    acceptSessionSignal({ type: 'stream.signal', sessionId: 's1', generationId: 'generation', eventId: 'done',
      eventSeq: 2, kind: 'completed', action: 'terminal', emittedAt: 2, deliveryDeadlineAt: 3,
      summary: { phase: 'completed', pendingPermission: false, pendingQuestions: 0 } });
    for (let i = 0; i < 12; i++) setSessionCache(`other-${i}`, makeCachedSession());
    assert.ok(getSessionCache('s1'));
    notifySessionReconciled({ sessionId: 's1', generationId: 'generation' });
    for (let i = 12; i < 24; i++) setSessionCache(`other-${i}`, makeCachedSession());
    assert.equal(getSessionCache('s1'), undefined);
  });

  it('updates the title without discarding cached messages', () => {
    const cached = makeCachedSession({ messages: [makeMessage({ id: 'preserve' })] });
    setSessionCache('s1', cached);

    updateCachedSessionTitle('s1', 'Renamed');

    assert.equal(getSessionCache('s1')?.sessionInfo.title, 'Renamed');
    assert.equal(getSessionCache('s1')?.messages[0]?.id, 'preserve');
  });

  it('retains the newly opened session when every older entry is still running', () => {
    for (let i = 0; i < 10; i++) {
      const sessionId = `active-${i}`;
      acceptSessionInventory({ type: 'stream.generation-inventory', sessionId, inventoryRevision: 1,
        activeGeneration: { generationId: 'generation', state: 'running', startedAt: 1, headSeq: 0, persistedProof: null },
        unreconciledGenerations: [] });
      setSessionCache(sessionId, makeCachedSession());
    }
    setSessionCache('new', makeCachedSession());
    appendCachedMessages('new', [makeMessage({ id: 'temp-new', session_id: 'new' })]);
    assert.equal(getSessionCache('new')?.messages.at(-1)?.id, 'temp-new');
    for (let i = 0; i < 10; i++) assert.ok(getSessionCache(`active-${i}`));
  });

  it('invalidate removes only the target session', () => {
    setSessionCache('s1', makeCachedSession());
    setSessionCache('s2', makeCachedSession());
    invalidateSessionCache('s1');
    assert.equal(getSessionCache('s1'), undefined);
    assert.ok(getSessionCache('s2'));
  });

  it('clearAll empties entire cache', () => {
    setSessionCache('s1', makeCachedSession());
    setSessionCache('s2', makeCachedSession());
    clearAllSessionCache();
    assert.equal(getSessionCache('s1'), undefined);
    assert.equal(getSessionCache('s2'), undefined);
  });
});
