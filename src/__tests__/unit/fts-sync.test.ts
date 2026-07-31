import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch { /* ignore on exit */ }
  }
});

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  getDb, closeDb, createSession, addMessage,
  updateMessageContent, updateLatestAssistantMessage, updateMessageBySessionAndHint,
} = require('../../lib/db') as typeof import('../../lib/db');

let sessionId: string;

function findFts(messageId: string): string | undefined {
  const row = getDb().prepare(
    'SELECT clean_text FROM message_texts WHERE message_id = ?'
  ).get(messageId) as { clean_text: string } | undefined;
  return row?.clean_text;
}

function session(name: string): string {
  const s = createSession(name);
  return s.id;
}

function setupTestDir(): void {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-fts-test-'));
  process.env.ZERONE_DATA_DIR = tmpDir;
  cleanupDirs.push(tmpDir);
}

describe('extractCleanText via addMessage', () => {
  before(() => { setupTestDir(); sessionId = session('extract-test'); });

  it('extracts text from JSON array', () => {
    const content = JSON.stringify([
      { type: 'text', text: 'Hello world' },
      { type: 'text', text: 'Foo bar' },
    ]);
    const msg = addMessage(sessionId, 'user', content);
    assert.equal(findFts(msg.id), 'Hello world Foo bar');
  });

  it('skips tool_use blocks', () => {
    const content = JSON.stringify([
      { type: 'text', text: 'Let me check' },
      { type: 'tool_use', name: 'Read', input: {} },
    ]);
    const msg = addMessage(sessionId, 'user', content);
    assert.equal(findFts(msg.id), 'Let me check');
  });

  it('skips JSON with only tool_use blocks', () => {
    const content = JSON.stringify([
      { type: 'tool_use', name: 'Read', input: {} },
    ]);
    const msg = addMessage(sessionId, 'user', content);
    assert.equal(findFts(msg.id), undefined);
  });

  it('passes plain string through', () => {
    const msg = addMessage(sessionId, 'user', 'Just a regular message');
    assert.equal(findFts(msg.id), 'Just a regular message');
  });

  it('indexes rendered Markdown text instead of Markdown syntax', () => {
    const msg = addMessage(sessionId, 'assistant', '# Heading\nSee [the docs](https://example.com) and `code`.');
    assert.equal(findFts(msg.id), 'Heading\nSee the docs and code.');
  });

  it('falls back to raw content for unparseable JSON', () => {
    const msg = addMessage(sessionId, 'user', '[invalid json]');
    assert.equal(findFts(msg.id), '[invalid json]');
  });
});

describe('addMessage + FTS search', () => {
  before(() => { setupTestDir(); sessionId = session('search-test'); });

  it('writes to message_texts and supports MATCH', () => {
    addMessage(sessionId, 'user', 'The payment flow is broken');
    const results = getDb().prepare(
      'SELECT clean_text FROM message_texts WHERE message_texts MATCH ? ORDER BY rank'
    ).all('payment') as { clean_text: string }[];
    assert.equal(results.length, 1);
    assert.match(results[0].clean_text, /payment/);
  });

  it('syncs with token_usage param', () => {
    const msg = addMessage(sessionId, 'assistant', 'Token test', { inputTokens: 10, outputTokens: 20, totalInputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0 });
    assert.equal(findFts(msg.id), 'Token test');
  });
});

describe('updateMessageContent', () => {
  before(() => { setupTestDir(); sessionId = session('update-test'); });

  it('syncs FTS after content update', () => {
    const msg = addMessage(sessionId, 'assistant', 'Old content');
    assert.equal(findFts(msg.id), 'Old content');
    updateMessageContent(msg.id, 'New content');
    assert.equal(findFts(msg.id), 'New content');
  });

  it('returns 0 for non-existent messageId', () => {
    assert.equal(updateMessageContent('no-such-id', 'x'), 0);
  });

  it('handles JSON content in update', () => {
    const msg = addMessage(sessionId, 'assistant', 'placeholder');
    const json = JSON.stringify([{ type: 'text', text: 'Updated with' }, { type: 'text', text: 'JSON blocks' }]);
    updateMessageContent(msg.id, json);
    assert.equal(findFts(msg.id), 'Updated with JSON blocks');
  });
});

describe('updateLatestAssistantMessage', () => {
  before(() => {
    setupTestDir();
    const s = createSession('latest-test');
    sessionId = s.id;
    addMessage(s.id, 'user', 'q1');
    addMessage(s.id, 'assistant', 'a1');
    addMessage(s.id, 'assistant', 'a2');
  });

  it('updates FTS for the latest assistant message', () => {
    updateLatestAssistantMessage(sessionId, 'Revised final answer');
    const latest = getDb().prepare(
      "SELECT id FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at DESC LIMIT 1"
    ).get(sessionId) as { id: string };
    assert.equal(findFts(latest.id), 'Revised final answer');
  });

  it('returns 0 when no assistant message exists', () => {
    const empty = createSession('empty-session');
    assert.equal(updateLatestAssistantMessage(empty.id, 'x'), 0);
  });
});

describe('updateMessageBySessionAndHint', () => {
  before(() => { setupTestDir(); sessionId = session('hint-test'); });

  it('syncs FTS via strategy 1 (rawRequestBlock)', () => {
    addMessage(sessionId, 'assistant', 'prefix ```image-gen-request\nprompt: draw a cat\n``` suffix');
    const newContent = JSON.stringify([{ type: 'text', text: 'Here is the image result' }]);
    const result = updateMessageBySessionAndHint(sessionId, newContent, '```image-gen-request\nprompt: draw a cat\n```');
    assert.ok(result.messageId);
    assert.equal(findFts(result.messageId!), 'Here is the image result');
  });

  it('syncs FTS via strategy 2 (promptHint)', () => {
    addMessage(sessionId, 'assistant', 'text ```image-gen-request\nprompt: draw a dog\n``` more');
    const result = updateMessageBySessionAndHint(sessionId, 'Final answer with image results', undefined, 'draw a dog');
    assert.ok(result.messageId);
    assert.equal(findFts(result.messageId!), 'Final answer with image results');
  });

  it('returns changes:0 when no match', () => {
    const r = updateMessageBySessionAndHint('no-session', 'c', 'block', 'hint');
    assert.equal(r.changes, 0);
    assert.equal(r.messageId, undefined);
  });
});

describe('transaction atomicity', () => {
  before(() => { setupTestDir(); sessionId = session('atomic-test'); });

  it('message and FTS are in sync after addMessage', () => {
    const msg = addMessage(sessionId, 'user', 'Atomic test');
    const db = getDb();
    const msgRow = db.prepare('SELECT content FROM messages WHERE id = ?').get(msg.id) as { content: string };
    const ftsRow = db.prepare('SELECT clean_text FROM message_texts WHERE message_id = ?').get(msg.id) as { clean_text: string };
    assert.equal(msgRow.content, 'Atomic test');
    assert.equal(ftsRow.clean_text, 'Atomic test');
  });

  it('message and FTS stay in sync after update', () => {
    const msg = addMessage(sessionId, 'assistant', 'Old');
    updateMessageContent(msg.id, 'New');
    const db = getDb();
    const msgRow = db.prepare('SELECT content FROM messages WHERE id = ?').get(msg.id) as { content: string };
    const ftsRow = db.prepare('SELECT clean_text FROM message_texts WHERE message_id = ?').get(msg.id) as { clean_text: string };
    assert.equal(msgRow.content, 'New');
    assert.equal(ftsRow.clean_text, 'New');
  });
});

after(() => {
  closeDb();
  if (originalDataDir === undefined) {
    delete process.env.ZERONE_DATA_DIR;
  } else {
    process.env.ZERONE_DATA_DIR = originalDataDir;
  }
});
