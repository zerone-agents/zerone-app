/**
 * Unit tests for session-revert DB helpers.
 *
 * - updateMessageSdkId: sets sdk_message_id on a message row
 * - getMessageSdkId: reads sdk_message_id by rowid
 * - truncateMessagesAfterKeepSdk: deletes messages after a rowid WITHOUT
 *   clearing chat_sessions.sdk_session_id (so the session can resume).
 *
 * Run with:
 *   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/session-revert-db.test.ts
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
  updateSdkSessionId,
  updateMessageSdkId,
  getMessageSdkId,
  truncateMessagesAfterKeepSdk,
} from '../../lib/db';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-revert-db-'));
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

function sdkSessionIdOf(sessionId: string): string {
  const row = getDb().prepare('SELECT sdk_session_id FROM chat_sessions WHERE id = ?').get(sessionId) as { sdk_session_id: string };
  return row.sdk_session_id;
}

describe('updateMessageSdkId', () => {
  it('sets sdk_message_id on an existing message', () => {
    const session = createSession('revert-set');
    const msg = addMessage(session.id, 'user', 'hello');

    updateMessageSdkId(msg.id, 'sdk-msg-abc');

    assert.equal(getMessageSdkId(rowidOf(msg.id)), 'sdk-msg-abc');
  });
});

describe('getMessageSdkId', () => {
  it('returns null when sdk_message_id is not set', () => {
    const session = createSession('revert-null');
    const msg = addMessage(session.id, 'user', 'no sdk id');

    assert.equal(getMessageSdkId(rowidOf(msg.id)), null);
  });

  it('returns the stored value when sdk_message_id is set', () => {
    const session = createSession('revert-read');
    const msg = addMessage(session.id, 'user', 'with sdk id');
    updateMessageSdkId(msg.id, 'sdk-msg-xyz');

    assert.equal(getMessageSdkId(rowidOf(msg.id)), 'sdk-msg-xyz');
  });
});

describe('truncateMessagesAfterKeepSdk', () => {
  it('deletes messages after the keep rowid and preserves sdk_session_id', () => {
    const session = createSession('revert-truncate');
    updateSdkSessionId(session.id, 'sdk-sess-keep-me');

    const m1 = addMessage(session.id, 'user', 'first');
    const m2 = addMessage(session.id, 'assistant', 'second');
    addMessage(session.id, 'user', 'third');

    const keepRowid = rowidOf(m2.id);
    const deleted = truncateMessagesAfterKeepSdk(session.id, keepRowid);

    assert.equal(deleted, 1, 'should delete exactly one message after the keep rowid');

    const remaining = getDb().prepare('SELECT COUNT(*) as cnt FROM messages WHERE session_id = ?').get(session.id) as { cnt: number };
    assert.equal(remaining.cnt, 2, 'two messages should remain');
    assert.equal(getMessageSdkId(rowidOf(m1.id)), null, 'm1 still present');
    assert.equal(
      getDb().prepare('SELECT id FROM messages WHERE id = ?').get(m1.id) !== undefined,
      true,
      'm1 preserved',
    );
    assert.equal(
      getDb().prepare('SELECT id FROM messages WHERE id = ?').get(m2.id) !== undefined,
      true,
      'm2 (keep rowid) preserved',
    );

    assert.equal(sdkSessionIdOf(session.id), 'sdk-sess-keep-me', 'sdk_session_id must NOT be cleared');
  });

  it('clears nothing when keep rowid is the last message', () => {
    const session = createSession('revert-noop');
    updateSdkSessionId(session.id, 'sdk-sess-keep-2');
    const m1 = addMessage(session.id, 'user', 'only');

    const deleted = truncateMessagesAfterKeepSdk(session.id, rowidOf(m1.id));

    assert.equal(deleted, 0, 'nothing deleted when keep rowid is the last row');
    assert.equal(sdkSessionIdOf(session.id), 'sdk-sess-keep-2');
  });
});
