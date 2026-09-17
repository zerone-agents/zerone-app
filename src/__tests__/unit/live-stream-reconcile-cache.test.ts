import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { mergeLiveMessages, reconcileGenerationCache } from '../../lib/live-stream/reconcile-cache';
import { clearAllSessionCache, getSessionCache, setSessionCache, type CachedSession } from '../../lib/session-cache';
import type { Message } from '../../types';

const originalFetch = globalThis.fetch;
const proof = { sessionId: 's', generationId: 'a', committedThroughSeq: 2, commitToken: 'token' };
const message = (id: string, content: string, role: Message['role'] = 'assistant', rowid?: number): Message => ({
  id, content, role, session_id: 's', created_at: '2026-09-08 00:00:00', _rowid: rowid,
});
const base: CachedSession = { messages: [], hasMore: false, cachedAt: 0, sessionInfo: { title: 'title', model: '', providerId: '',
  workspaceDirectory: '', workingDirectory: '', permissionProfile: 'default', agentId: '', isUserBound: false } };

describe('generation cache reconciliation', () => {
  beforeEach(() => clearAllSessionCache());
  afterEach(() => { globalThis.fetch = originalFetch; clearAllSessionCache(); });

  it('merges durable messages idempotently and preserves the next generation optimistic user message', () => {
    const old = [message('temp-1', 'first question', 'user'), message('temp-2', 'next question', 'user')];
    const persisted = [message('u', 'first question', 'user', 1), message('a', 'answer', 'assistant', 2)];
    const merged = mergeLiveMessages(old, persisted);
    assert.deepEqual(merged.map(item => item.id), ['u', 'a', 'temp-2']);
    assert.deepEqual(mergeLiveMessages(merged, persisted), merged);
  });

  it('removes an already-cached optimistic echo when the generation assistant arrives', () => {
    const previous = [
      message('old-u', 'older question', 'user', 1),
      message('old-a', 'older answer', 'assistant', 2),
      message('u', '[{"type":"text","text":"current question"}]', 'user', 3),
      message('temp-current', '[{"type":"text","text":"current question"}]', 'user'),
    ];
    const incoming = [
      message('u', '[{"type":"text","text":"current question"}]', 'user', 3),
      message('a', 'current answer', 'assistant', 4),
    ];

    assert.deepEqual(
      mergeLiveMessages(previous, incoming).map(item => item.id),
      ['old-u', 'old-a', 'u', 'a'],
    );
  });

  it('replaces an optimistic attachment message after persisted file metadata changes', () => {
    const optimisticContent = JSON.stringify([{
      type: 'text',
      text: '<!--files:[{"id":"file-1","name":"brief.md","type":"text/markdown","size":12}]-->make slides',
    }]);
    const persistedContent = JSON.stringify([{
      type: 'text',
      text: '<!--files:[{"id":"file-1","name":"brief.md","type":"text/markdown","size":17,"filePath":"/uploads/brief.md"}]-->make slides',
    }]);

    assert.deepEqual(
      mergeLiveMessages(
        [message('temp-file', optimisticContent, 'user')],
        [message('file-user', persistedContent, 'user', 1)],
      ).map(item => item.id),
      ['file-user'],
    );
  });

  it('replaces an optimistic compact command stored later as plain text', () => {
    const displayMessage = 'Compress context(/compact)';

    assert.deepEqual(
      mergeLiveMessages(
        [message('temp-compact', JSON.stringify([{ type: 'text', text: displayMessage }]), 'user')],
        [message('compact-user', displayMessage, 'user', 1)],
      ).map(item => item.id),
      ['compact-user'],
    );
  });

  it('validates exact proof before changing cache and rereads concurrent cache updates after fetch', async () => {
    setSessionCache('s', { ...base, messages: [message('old', 'older', 'assistant', 1)] });
    globalThis.fetch = (async input => {
      const url = String(input);
      if (url.includes('generationId=')) return Response.json({ proof, messages: [message('a', 'answer', 'assistant', 3)] });
      // A later generation changes the cache while the HTTP read is pending.
      setSessionCache('s', { ...base, messages: [message('old', 'older', 'assistant', 1), message('temp-b', 'next', 'user')] });
      return Response.json({ messages: [message('u', 'question', 'user', 2)], hasMore: false });
    }) as typeof fetch;
    assert.deepEqual(await reconcileGenerationCache(proof, new AbortController().signal), proof);
    assert.deepEqual(getSessionCache('s')?.messages.map(item => item.id), ['old', 'u', 'a', 'temp-b']);
  });

  it('does not accept a mismatched proof or mutate cache after cancellation', async () => {
    setSessionCache('s', base);
    globalThis.fetch = (async () => Response.json({ proof: { ...proof, commitToken: 'wrong' }, messages: [] })) as typeof fetch;
    await assert.rejects(reconcileGenerationCache(proof, new AbortController().signal), /proof/);
    assert.equal(getSessionCache('s'), base);
    const abort = new AbortController();
    globalThis.fetch = (async input => {
      if (String(input).includes('generationId=')) return Response.json({ proof, messages: [message('a', 'answer')] });
      abort.abort(); return Response.json({ messages: [], hasMore: false });
    }) as typeof fetch;
    await assert.rejects(reconcileGenerationCache(proof, abort.signal), /cancelled/);
    assert.equal(getSessionCache('s'), base);
  });
});
