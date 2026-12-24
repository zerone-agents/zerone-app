import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { mergeLiveMessages, mergeSessionHistory, reconcileGenerationCache } from '../../lib/live-stream/reconcile-cache';
import { addPendingUserMessage, clearAllSessionCache, getPendingUserMessages, getSessionCache, setSessionCache, type CachedSession } from '../../lib/session-cache';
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

  it('replaces only the interrupted send, keeping its position across navigation and a same-text retry', () => {
    addPendingUserMessage(message('temp-first', 'same', 'user'));
    addPendingUserMessage(message('temp-retry', 'same', 'user'));
    const recovery = { ...message('recovery:g', 'same', 'user'), _recoveredInput: { clientMessageId: 'temp-first' } };
    const error = message('e', 'interrupted', 'error');
    const initial = mergeSessionHistory('s', [], [recovery, error], { matchCachedUserEchoes: false });
    assert.deepEqual(initial.acknowledgedPendingIds, ['temp-first']);
    assert.deepEqual(initial.messages.map(m => m.id), ['recovery:g', 'e', 'temp-retry']);
    const next = mergeLiveMessages(initial.messages, [recovery, error]);
    assert.deepEqual(next, initial.messages);
    const saved = [message('u', 'same', 'user'), message('a', 'done')];
    const complete = mergeSessionHistory('s', next, [recovery, error, ...saved]);
    assert.deepEqual(complete.messages, [recovery, error, ...saved]);
    assert.deepEqual(complete.acknowledgedPendingIds, ['temp-first', 'temp-retry']);
  });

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

  const imageFile = { id: 'image-1', name: 'capture.png', type: 'image/png', size: 12 };
  const imageBlock = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'resized-image' } };
  const imageText = (files: unknown[], text = '这里月份选择改成中文') => `<!--files:${JSON.stringify(files)}-->${text}`;
  const imageEcho = (files: unknown[] = [{ ...imageFile, filePath: '/uploads/capture.png' }]) => [
    imageBlock,
    { type: 'text', text: `[User attached image: /uploads/capture.png (capture.png)]\n\n${imageText(files)}` },
  ];
  const pendingImage = () => message('temp-image', JSON.stringify([
    { type: 'text', text: imageText([{ ...imageFile, data: 'original-image' }]) },
  ]), 'user');

  it('replaces an image echo despite SDK image resizing and generated path references', () => {
    const durable = message('image-user', JSON.stringify(imageEcho()), 'user', 1);
    const merged = mergeLiveMessages([pendingImage()], [durable]);
    assert.deepEqual(merged, [durable]);
    assert.deepEqual(mergeLiveMessages(merged, [durable]), [durable]);
  });

  it('keeps unrelated or uncorroborated image bodies distinct from pending attachments', () => {
    const alternatives = [
      imageEcho([{ ...imageFile, id: 'different-image', filePath: '/uploads/capture.png' }]),
      [imageBlock, ...imageEcho()],
      [imageBlock, { type: 'text', text: '这里月份选择改成中文' }],
      imageEcho([{ name: imageFile.name, type: imageFile.type, filePath: '/uploads/capture.png' }]),
      imageEcho([null]),
      [...imageEcho(), { type: 'unknown', content: 'keep this block' }],
      [imageBlock, { type: 'text', text: `[User attached image: /different/capture.png (capture.png)]\n\n${imageText([{ ...imageFile, filePath: '/uploads/capture.png' }])}` }],
      [imageBlock, { type: 'text', text: imageText([{ ...imageFile, filePath: '/uploads/capture.png' }], 'different question') }],
    ];
    for (const content of alternatives) {
      const durable = message('other-image-user', JSON.stringify(content), 'user', 1);
      assert.deepEqual(mergeLiveMessages([pendingImage()], [durable]).map(item => item.id),
        ['other-image-user', 'temp-image'], JSON.stringify(content));
    }
  });

  it('keeps a repeated question after a failed turn until a new durable user identity arrives', () => {
    const history = [message('old-user', '你好', 'user', 1), message('old-error', 'failed', 'error', 2)];
    const pending = message('temp-next', '你好', 'user');
    const refreshed = mergeLiveMessages([...history, pending], history, { matchCachedUserEchoes: false });
    assert.deepEqual(refreshed.map(item => item.id), ['old-user', 'old-error', 'temp-next']);

    const committed = [...history, message('new-user', '你好', 'user', 3), message('new-answer', 'answer', 'assistant', 4)];
    assert.deepEqual(mergeLiveMessages(refreshed, committed, { matchCachedUserEchoes: false }).map(item => item.id),
      committed.map(item => item.id));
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

  it('acknowledges a compact command only by its stable SDK identity, never an older identical command', () => {
    const pending = { ...message('temp-compact-command:new', 'Compress context(/compact)', 'user'),
      sdk_message_id: 'compact-command:new' };
    const old = { ...message('old-command', pending.content, 'user'), sdk_message_id: 'compact-command:old' };
    assert.deepEqual(mergeLiveMessages([pending], [old]), [old, pending]);
    const durable = { ...message('new-command', '压缩上下文(/compact)', 'user'), sdk_message_id: pending.sdk_message_id };
    assert.deepEqual(mergeLiveMessages([old, pending], [old, durable]), [old, durable]);
  });

  it('does not consume an ordinary pending message with a same-text compact command echo', () => {
    const pending = message('temp-ordinary', 'Compress context(/compact)', 'user');
    const command = { ...message('command', pending.content, 'user'), sdk_message_id: 'compact-command:new' };
    assert.deepEqual(mergeLiveMessages([pending], [command]), [command, pending]);
    const durable = message('ordinary', pending.content, 'user');
    assert.deepEqual(mergeLiveMessages([command, pending], [command, durable]), [command, durable]);
  });

  const skillContent = (text: string, name = 'db-design') => JSON.stringify([
    { type: 'skill', name }, { type: 'text', text },
  ]);

  it('acknowledges skill-tagged input from plain, block, and unchanged display echoes', () => {
    const pending = message('temp-skill', skillContent('你好'), 'user');
    addPendingUserMessage(pending);
    for (const content of ['你好', JSON.stringify([{ type: 'text', text: '你好' }]), pending.content]) {
      const durable = message('skill-user', content, 'user', 1);
      const merged = mergeSessionHistory('s', [], [durable]);
      assert.deepEqual(merged.messages, [durable]);
      assert.deepEqual(merged.acknowledgedPendingIds, [pending.id]);
      assert.equal(pending.content, skillContent('你好'), 'comparison must not rewrite the displayed input');
    }
  });

  it('matches skill-tagged image input by attachment identity and keeps mismatches pending', () => {
    const pending = message('temp-skill-image', skillContent(imageText([{ ...imageFile, data: 'original-image' }])), 'user');
    const durable = message('image-user', JSON.stringify(imageEcho()), 'user', 1);
    assert.deepEqual(mergeLiveMessages([pending], [durable]), [durable]);
    const other = message('other-image-user', JSON.stringify(imageEcho([
      { ...imageFile, id: 'other-image', filePath: '/uploads/capture.png' },
    ])), 'user', 1);
    assert.deepEqual(mergeLiveMessages([pending], [other]), [other, pending]);
  });

  it('prefers a complete skill display echo before using a body-only match', () => {
    const tagged = message('temp-tagged', skillContent('你好'), 'user');
    const plain = message('temp-plain', '你好', 'user');
    const incoming = [message('plain-user', '你好', 'user', 1), message('tagged-user', tagged.content, 'user', 2)];
    assert.deepEqual(mergeLiveMessages([tagged, plain], incoming), incoming);
  });

  it('does not acknowledge repeated skill-tagged questions with old or already consumed echoes', () => {
    const old = message('old-user', '你好', 'user', 1);
    const first = { ...message('temp-first', skillContent('你好'), 'user'), _optimisticBaselineUserIds: [old.id] };
    const second = { ...message('temp-second', skillContent('你好', 'other-skill'), 'user'), _optimisticBaselineUserIds: [old.id] };
    const previous = [old, first, second];
    assert.deepEqual(mergeLiveMessages(previous, [old]), previous);
    const next = message('new-user', '你好', 'user', 2);
    assert.deepEqual(mergeLiveMessages(previous, [old, next]), [old, next, second]);
  });

  it('preserves literal skill JSON and does not discard unknown or malformed display blocks', () => {
    const textBlock = { type: 'text', text: '你好' };
    for (const blocks of [
      [{ type: 'skill', name: 'db-design', content: 'authored content' }, textBlock],
      [{ type: 'skill', name: '' }, textBlock],
      [{ type: 'skill', name: 42 }, textBlock],
      [textBlock, { type: 'skill', name: 'db-design' }],
      [{ type: 'skill', name: 'db-design' }, textBlock, { type: 'unknown', content: 'keep' }],
      [{ type: 'skill', name: 'db-design' }, { ...textBlock, extra: 'keep' }],
      [{ type: 'text', text: skillContent('你好') }],
    ]) {
      const pending = message('temp-unknown', JSON.stringify(blocks), 'user');
      const durable = message('plain-user', '你好', 'user', 1);
      assert.deepEqual(mergeLiveMessages([pending], [durable]), [durable, pending]);
    }
    const literal = message('temp-literal', JSON.stringify([{ type: 'text', text: skillContent('你好') }]), 'user');
    const durable = message('literal-user', skillContent('你好'), 'user', 1);
    // Never remove skill-shaped content from the authoritative side merely to
    // make an unrelated plain input match.
    const plain = message('temp-plain', JSON.stringify([textBlock]), 'user');
    assert.deepEqual(mergeLiveMessages([plain], [durable]), [durable, plain]);
    assert.deepEqual(mergeLiveMessages([literal], [message('literal-blocks', literal.content, 'user', 1)]).map(item => item.id), ['literal-blocks']);
  });

  it('prefers current SDK input over a late proof for its original checkpoint and preserves a same-text retry', async () => {
    const revision = (recordId: string, content: string): Message => ({
      ...message(recordId, content, 'user'), _clientMessageId: 'temp-first',
      sources: [{ sessionId: 'sdk', branchId: 'main', messageId: 'input', recordId }],
    });
    const original = revision('original', 'old');
    const latest = revision('latest', 'same');
    setSessionCache('s', { ...base, messages: [original] });
    addPendingUserMessage(message('temp-next', 'same', 'user'));
    globalThis.fetch = async input => Response.json(String(input).includes('generationId=')
      ? { proof, messages: [original] } : { messages: [latest], hasMore: false });
    await reconcileGenerationCache(proof, new AbortController().signal);
    assert.deepEqual(getSessionCache('s')?.messages.map(m => m.id), ['latest', 'temp-next']);
    assert.deepEqual(getPendingUserMessages('s').map(m => m.id), ['temp-next']);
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

  it('converges split history and generation projections without resurrecting compact cards on a late partial handoff', async () => {
    const projected = (id: string, records: string[]): Message => ({
      ...message(id, id), sources: records.map(recordId => ({
        sessionId: 'sdk-session', branchId: 'main', messageId: `message-${recordId}`, recordId,
      })),
    });
    const user = message('u', 'Continue', 'user');
    const first = projected('first', ['first']);
    const compact = projected('compact', ['summary']);
    const final = projected('final', ['final']);
    const partial = projected('partial', ['first', 'tool']);
    const complete = projected('complete', ['first', 'tool', 'summary', 'final']);
    const pending = message('temp-next', 'Next question', 'user');
    setSessionCache('s', { ...base, messages: [user, first, compact, final, pending] });
    globalThis.fetch = (async input => Response.json(String(input).includes('generationId=')
      ? { proof, messages: [user, complete] }
      : { messages: [user, partial, compact, final], hasMore: false })) as typeof fetch;
    await reconcileGenerationCache(proof, new AbortController().signal);
    const assertComplete = () => {
      const messages = getSessionCache('s')!.messages;
      assert.deepEqual(messages.map(item => item.id), ['u', 'complete', 'temp-next']);
      assert.deepEqual(messages[1].sources, complete.sources);
      assert.equal(messages[2], pending);
    };
    assertComplete();

    // History is now complete, but a delayed generation response still carries
    // the former split projection. It cannot add the same records a second time.
    globalThis.fetch = (async input => Response.json(String(input).includes('generationId=')
      ? { proof, messages: [partial, compact] }
      : { messages: [user, complete], hasMore: false })) as typeof fetch;
    await reconcileGenerationCache(proof, new AbortController().signal);
    await reconcileGenerationCache(proof, new AbortController().signal);
    assertComplete();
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

  it('recovers failed compaction into one work group across history and generation cache handoffs', async () => {
    const user = message('u', 'Continue', 'user');
    const work: Message = { ...message('work', 'Working'), sources: [{
      sessionId: 'sdk-session', branchId: 'main', messageId: 'work-message', recordId: 'work-record',
    }] };
    const failure = message('event:failure', '[{"type":"compact","phase":"failed","error":"400"}]');
    // The projection may retain its SDK-derived ID while gaining runtime events.
    const grouped: Message = { ...work, runtimeEventIds: [failure.id], content: JSON.stringify([
      { type: 'text', text: 'Working' }, { type: 'compact', phase: 'failed', error: '400' },
    ]) };
    const pending = message('temp-next', 'Next question', 'user');
    const expected = [...JSON.parse(JSON.stringify([user, grouped])) as Message[], pending];
    setSessionCache('s', { ...base, messages: [user, work, failure, pending] });
    globalThis.fetch = (async input => Response.json(String(input).includes('generationId=')
      ? { proof, messages: [grouped] }
      : { messages: [user, work, failure], hasMore: false })) as typeof fetch;
    await reconcileGenerationCache(proof, new AbortController().signal);
    assert.deepEqual(getSessionCache('s')!.messages, expected);

    globalThis.fetch = (async input => Response.json(String(input).includes('generationId=')
      ? { proof, messages: [work, failure] }
      : { messages: [user, grouped], hasMore: false })) as typeof fetch;
    await reconcileGenerationCache(proof, new AbortController().signal);
    await reconcileGenerationCache(proof, new AbortController().signal);
    assert.deepEqual(getSessionCache('s')!.messages, expected,
      'a stale split response must not remove the inline failure or restore its standalone card');
  });

  it('does not consume the next identical question when an older failed generation reconciles late', async () => {
    const old = [message('a-user', '你好', 'user', 1), message('a-error', 'failed', 'error', 2)];
    const next = Object.assign(message('temp-b', '你好', 'user'), { _optimisticBaselineUserIds: ['a-user'] });
    setSessionCache('s', { ...base, messages: [...old, next] });
    globalThis.fetch = (async input => Response.json(String(input).includes('generationId=')
      ? { proof, messages: old } : { messages: old, hasMore: false })) as typeof fetch;

    await reconcileGenerationCache(proof, new AbortController().signal);
    assert.deepEqual(getSessionCache('s')?.messages.map(item => item.id), ['a-user', 'a-error', 'temp-b']);
    const nextProof = { ...proof, generationId: 'b', commitToken: 'next-token' };
    const nextCommitted = [message('b-user', '你好', 'user', 3), message('b-answer', 'answer', 'assistant', 4)];
    globalThis.fetch = (async input => Response.json(String(input).includes('generationId=')
      ? { proof: nextProof, messages: nextCommitted } : { messages: [...old, ...nextCommitted], hasMore: false })) as typeof fetch;
    await reconcileGenerationCache(nextProof, new AbortController().signal);
    await reconcileGenerationCache(nextProof, new AbortController().signal);
    assert.deepEqual(getSessionCache('s')?.messages.map(item => item.id), ['a-user', 'a-error', 'b-user', 'b-answer']);
  });

  it('overlays pending input without a cache and does not treat a partial history page as acknowledgement', () => {
    const pending = message('temp-user', 'new question', 'user');
    addPendingUserMessage(pending);
    const oldHistory = [message('old', 'old answer', 'assistant', 1)];
    const merged = mergeSessionHistory('s', [], oldHistory, { matchCachedUserEchoes: false });
    assert.deepEqual(merged.messages.map(item => item.id), ['old', 'temp-user']);
    assert.deepEqual(merged.acknowledgedPendingIds, []);
    assert.deepEqual(getPendingUserMessages('s'), [pending]);
    assert.deepEqual(mergeSessionHistory('other', [], []).messages, []);
  });

  it('reconciles a cacheless input and only acknowledges that send after metadata and proof are read', async () => {
    addPendingUserMessage(message('temp-first', 'question', 'user'));
    const next = message('temp-next', 'next question', 'user');
    const durable = [message('u', 'question', 'user', 1), message('a', 'answer', 'assistant', 2)];
    globalThis.fetch = (async input => {
      const url = String(input);
      if (url.includes('generationId=')) return Response.json({ proof, messages: durable });
      if (url.includes('/messages?')) return Response.json({ messages: durable, hasMore: false });
      assert.equal(getSessionCache('s'), undefined);
      assert.equal(getPendingUserMessages('s')[0]?.id, 'temp-first');
      addPendingUserMessage(next);
      return Response.json({ session: { id: 's', title: 'session' } });
    }) as typeof fetch;

    await reconcileGenerationCache(proof, new AbortController().signal);
    assert.deepEqual(getSessionCache('s')?.messages.map(item => item.id), ['u', 'a', 'temp-next']);
    assert.deepEqual(getPendingUserMessages('s'), [next]);
    await reconcileGenerationCache(proof, new AbortController().signal);
    assert.deepEqual(getSessionCache('s')?.messages.map(item => item.id), ['u', 'a', 'temp-next']);
    assert.deepEqual(getPendingUserMessages('s'), [next]);
  });

  it('leaves cacheless pending input intact if persistence proof validation fails', async () => {
    const pending = message('temp-user', 'question', 'user');
    addPendingUserMessage(pending);
    globalThis.fetch = (async () => Response.json({ proof: { ...proof, commitToken: 'wrong' }, messages: [] })) as typeof fetch;
    await assert.rejects(reconcileGenerationCache(proof, new AbortController().signal), /proof/);
    assert.equal(getSessionCache('s'), undefined);
    assert.deepEqual(getPendingUserMessages('s'), [pending]);
  });
});
