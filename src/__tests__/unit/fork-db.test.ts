/**
 * Unit tests for copyMessagesToSession DB helper (fork support).
 *
 * Run with:
 *   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/fork-db.test.ts
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';

import {
  closeDb,
  getDb,
  createSession,
  addMessage,
  getMessages,
  updateMessageSdkId,
  getMessageSdkId,
  copyMessagesToSession,
} from '../../lib/db';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-fork-db-'));
process.env.YIONE_DATA_DIR = tmpDir;

before(() => {
  closeDb();
});

after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function rowidOf(messageId: string): number {
  const row = getDb().prepare('SELECT rowid as rowid FROM messages WHERE id = ?').get(messageId) as { rowid: number } | undefined;
  if (!row) throw new Error(`message ${messageId} not found`);
  return row.rowid;
}

describe('copyMessagesToSession', () => {
  it('copies messages up to and including upToRowid', () => {
    const src = createSession('fork-copy-src');
    const m1 = addMessage(src.id, 'user', 'hello');
    const m2 = addMessage(src.id, 'assistant', 'hi there');
    addMessage(src.id, 'user', 'second');
    addMessage(src.id, 'assistant', 'reply');

    const dst = createSession('fork-copy-dst');
    const count = copyMessagesToSession(src.id, dst.id, rowidOf(m2.id));

    const { messages } = getMessages(dst.id, { limit: 100 });
    assert.equal(count, 2);
    assert.equal(messages.length, 2);
    assert.equal(messages[0].role, 'user');
    assert.equal(messages[0].content, 'hello');
    assert.equal(messages[1].role, 'assistant');
    assert.equal(messages[1].content, 'hi there');
  });

  it('preserves sdk_message_id on copied messages', () => {
    const src = createSession('fork-sdk-src');
    const m1 = addMessage(src.id, 'user', 'hello');
    addMessage(src.id, 'assistant', 'hi');
    updateMessageSdkId(m1.id, 'sdk-msg-preserved');

    const dst = createSession('fork-sdk-dst');
    copyMessagesToSession(src.id, dst.id, rowidOf(m1.id));

    const { messages } = getMessages(dst.id, { limit: 100 });
    assert.equal(messages.length, 1);
    assert.equal(getMessageSdkId(messages[0].id), 'sdk-msg-preserved');
  });

  it('copies nothing when upToRowid is 0', () => {
    const src = createSession('fork-empty-src');
    addMessage(src.id, 'user', 'hello');

    const dst = createSession('fork-empty-dst');
    const count = copyMessagesToSession(src.id, dst.id, 0);

    const { messages } = getMessages(dst.id, { limit: 100 });
    assert.equal(count, 0);
    assert.equal(messages.length, 0);
  });
});
