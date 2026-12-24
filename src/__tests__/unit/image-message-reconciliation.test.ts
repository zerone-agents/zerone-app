import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { prepareOperation, type MessageRecord } from '@zerone-agent/agent-sdk/store';
import { processFileAttachments, resolveStreamFiles } from '../../app/api/chat/_file-attachments';
import { buildFinalPrompt } from '../../lib/agent-client/build-prompt';
import { initDb } from '../../lib/db/migrations';
import { projectRecordSnapshot } from '../../lib/session-store/app-history';
import { mergeSessionHistory, reconcileGenerationCache } from '../../lib/live-stream/reconcile-cache';
import { addPendingUserMessage, clearAllSessionCache, getPendingUserMessages, getSessionCache } from '../../lib/session-cache';
import { parseContentBlocks, parseMessageFiles, parseUserInput } from '../../components/chat/message-parsers';
import { createTestSessionStore } from './helpers/session-store-fixture';
import type { ChatSession, FileAttachment, Message } from '../../types';

const sessionId = 'image-session';
const userText = '这里月份选择改成中文';
const imageData = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const originalFetch = globalThis.fetch;

describe('SDK image stripping in user message history', () => {
  const placeholder = { type: 'text', text: '[Image: image/jpeg, 1.5MB — removed to fit request size limit]' };
  const file = { id: 'one', name: 'one.png', filePath: '/repo/one.png', type: 'image/png', size: 1500000 };
  const body = (files: unknown[]) => ({ type: 'text', text: `<!--files:${JSON.stringify(files)}-->${userText}` });

  it('shows both original images in image-agent mode after partial and complete stripping', () => {
    const second = { ...file, id: 'two', name: 'two.png', filePath: '/repo/two.png' };
    const files = [file, second];
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/gif', data: imageData } };
    for (const remaining of [image, placeholder]) {
      const content = JSON.stringify([placeholder, remaining, body(files)]);
      assert.deepEqual(parseUserInput(content, 'sdk'), { files, text: userText, skillName: null });
      const blocks = parseContentBlocks(content, { sdkUser: true });
      assert.deepEqual(blocks.flatMap(block => block.type === 'text' ? [parseMessageFiles(block.content)] : []),
        [{ files, text: userText }]);
    }
  });

  it('retains literal placeholders in ordinary multi-text messages and uncorroborated attachment examples', () => {
    const examples = [
      [placeholder],
      [placeholder, { type: 'text', text: userText }],
      [placeholder, body([{ name: file.name, type: file.type, filePath: file.filePath }])],
      [placeholder, { type: 'text', text: 'Example: ' + body([file]).text }],
      [placeholder, { type: 'text', text: 'other' }, body([file])],
      [placeholder, placeholder, body([file])],
    ];
    for (const blocks of examples) {
      const content = JSON.stringify(blocks);
      assert.deepEqual(parseUserInput(content, 'sdk'), { files: [], text: placeholder.text, skillName: null });
      assert.deepEqual(parseContentBlocks(content, { sdkUser: true }),
        blocks.map(block => ({ type: 'text', content: block.text })));
    }
  });
});

function imageFile(id = 'image-1'): FileAttachment {
  return { id, name: `${id}.gif`, type: 'image/gif', size: Buffer.byteLength(imageData, 'base64'), data: imageData };
}

async function prepareTurn(directory: string, files: FileAttachment[], turn: number, imageAgentMode = false) {
  // Match useChatSendMessage's optimistic displayOverride, including inline
  // preview data. The durable side below runs the actual attachment/prompt and
  // SQLite history paths instead of inventing a matching display payload.
  const displayOverride = JSON.stringify([{ type: 'text', text: `<!--files:${JSON.stringify(files.map(file => ({
    id: file.id, name: file.name, type: file.type, size: file.size,
    ...(file.type.startsWith('image/') ? { data: file.data } : {}),
  })))}-->${userText}` }]);
  const session = { id: sessionId, title: 'Attachment regression', working_directory: directory } as ChatSession;
  const processed = processFileAttachments(userText, displayOverride, files, session);
  const sdkContent = await buildFinalPrompt({
    prompt: processed.promptContent,
    files: resolveStreamFiles(files, processed.fileMeta),
    useHistory: false, workingDirectory: directory, imageAgentMode,
  });
  const timestamp = `2026-12-03T00:00:0${turn}.000Z`;
  const records: MessageRecord[] = [{
    recordId: `user-${turn}`, messageId: `sdk-user-${turn}`, kind: 'message', actor: { kind: 'main' }, createdAt: timestamp,
    message: { id: `sdk-user-${turn}`, role: 'user', content: sdkContent as MessageRecord['message']['content'] },
  }, {
    recordId: `assistant-${turn}`, messageId: `sdk-assistant-${turn}`, kind: 'message', actor: { kind: 'main' }, createdAt: timestamp,
    message: { id: `sdk-assistant-${turn}`, role: 'assistant', content: 'done' },
  }];
  const db = new Database(':memory:');
  initDb(db);
  let durable: Message[];
  try {
    const store = createTestSessionStore(db);
    await store.commit('sdk', prepareOperation('sdk', {
      kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'branch', newRecords: records },
    }));
    const history = await store.loadHistory('sdk', 'branch', {});
    assert.equal(history.records.filter(record => record.message.role === 'user').length, 1);
    durable = projectRecordSnapshot(sessionId, 'sdk', 'branch', history.records, new Map(), new Set());
  } finally {
    db.close();
  }
  const pending: Message = {
    id: `temp-${turn}`, session_id: sessionId, role: 'user', content: displayOverride, created_at: timestamp,
  };
  return {
    pending, durable,
    proof: { sessionId, generationId: `generation-${turn}`, committedThroughSeq: 2, commitToken: `token-${turn}` },
  };
}

function respondWith(turn: Awaited<ReturnType<typeof prepareTurn>>, history = turn.durable) {
  globalThis.fetch = (async input => {
    const url = String(input);
    if (url.includes('generationId=')) return Response.json({ proof: turn.proof, messages: turn.durable });
    if (url.includes('/messages?')) return Response.json({ messages: history, hasMore: false });
    return Response.json({ session: { id: sessionId, title: 'Attachment regression' } });
  }) as typeof fetch;
}

describe('image sends reconcile with SDK attachment history', () => {
  let directory: string;
  beforeEach(() => {
    clearAllSessionCache();
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-image-reconciliation-'));
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearAllSessionCache();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  for (const scenario of [
    { name: 'an uploaded image', files: () => [imageFile()], imageAgentMode: false },
    { name: 'two uploaded images', files: () => [imageFile(), imageFile('image-2')], imageAgentMode: false },
    { name: 'an image and a document', files: () => [imageFile(), {
      id: 'document-1', name: 'brief.md', type: 'text/markdown', size: 4, data: Buffer.from('text').toString('base64'),
    }], imageAgentMode: false },
    { name: 'an image in image-agent mode', files: () => [imageFile()], imageAgentMode: true },
  ]) {
    it(`replaces the pending echo for ${scenario.name} and repeated reconciliation stays idempotent`, async () => {
      const files = scenario.files();
      const turn = await prepareTurn(directory, files, 1, scenario.imageAgentMode);
      const user = turn.durable.filter(message => message.role === 'user');
      assert.equal(user.length, 1, 'durable history contains only one user record');
      const restored = parseUserInput(user[0].content, 'sdk');
      assert.equal(restored.text, userText);
      assert.deepEqual(restored.files.map(file => file.id), files.map(file => file.id));
      const visible = parseContentBlocks(user[0].content).flatMap(block => block.type === 'text' ? [parseMessageFiles(block.content)] : []);
      assert.deepEqual(visible.map(block => block.text), [userText]);
      assert.deepEqual(visible.flatMap(block => block.files.map(file => file.id)), files.map(file => file.id));

      addPendingUserMessage(turn.pending);
      const merged = mergeSessionHistory(sessionId, [], turn.durable);
      assert.deepEqual(merged.messages.map(message => message.id), ['user-1', 'assistant-1']);
      assert.deepEqual(merged.acknowledgedPendingIds, ['temp-1']);

      respondWith(turn);
      await reconcileGenerationCache(turn.proof, new AbortController().signal);
      assert.deepEqual(getPendingUserMessages(sessionId), []);
      const cached = getSessionCache(sessionId)?.messages;
      assert.deepEqual(cached?.map(message => message.id), ['user-1', 'assistant-1']);
      await reconcileGenerationCache(turn.proof, new AbortController().signal);
      assert.deepEqual(getSessionCache(sessionId)?.messages, cached);
    });
  }

  it('does not consume a second identical image send when the preceding generation reconciles again', async () => {
    const files = [imageFile()];
    const first = await prepareTurn(directory, files, 1);
    addPendingUserMessage(first.pending);
    respondWith(first);
    await reconcileGenerationCache(first.proof, new AbortController().signal);
    assert.deepEqual(getPendingUserMessages(sessionId), []);

    const second = await prepareTurn(directory, files, 2);
    second.pending._optimisticBaselineUserIds = ['user-1'];
    addPendingUserMessage(second.pending);
    await reconcileGenerationCache(first.proof, new AbortController().signal);
    assert.deepEqual(getPendingUserMessages(sessionId).map(message => message.id), ['temp-2']);
    assert.deepEqual(getSessionCache(sessionId)?.messages.map(message => message.id), ['user-1', 'assistant-1', 'temp-2']);

    respondWith(second, [...first.durable, ...second.durable]);
    await reconcileGenerationCache(second.proof, new AbortController().signal);
    assert.deepEqual(getPendingUserMessages(sessionId), []);
    assert.deepEqual(getSessionCache(sessionId)?.messages.map(message => message.id), ['user-1', 'assistant-1', 'user-2', 'assistant-2']);
    await reconcileGenerationCache(second.proof, new AbortController().signal);
    assert.deepEqual(getSessionCache(sessionId)?.messages.filter(message => message.role === 'user').map(message => message.id), ['user-1', 'user-2']);
  });
});
