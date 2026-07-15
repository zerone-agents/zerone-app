import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getSessionCache,
  setSessionCache,
  appendCachedMessages,
  updateCachedSessionTitle,
  invalidateSessionCache,
  clearAllSessionCache,
  type CachedSession,
} from '../../lib/session-cache';
import type { Message } from '../../types';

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
      extraDirectories: [],
      isUserBound: false,
    },
    cachedAt: Date.now(),
    ...overrides,
  };
}

describe('session-cache', () => {
  beforeEach(() => {
    clearAllSessionCache();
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

  it('updates the title without discarding cached messages', () => {
    const cached = makeCachedSession({ messages: [makeMessage({ id: 'preserve' })] });
    setSessionCache('s1', cached);

    updateCachedSessionTitle('s1', 'Renamed');

    assert.equal(getSessionCache('s1')?.sessionInfo.title, 'Renamed');
    assert.equal(getSessionCache('s1')?.messages[0]?.id, 'preserve');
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
