import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const originalDataDir = process.env.ZERONE_DATA_DIR;
let testDir: string;

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  addMessage,
  closeDb,
  createSession,
  getDb,
  searchActiveSessions,
  searchSessionMessages,
  updateSessionStatus,
} = require('../../lib/db') as typeof import('../../lib/db');

describe('session search', () => {
  before(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-session-search-'));
    process.env.ZERONE_DATA_DIR = testDir;
  });

  it('groups message matches by active session', () => {
    const session = createSession('Architecture notes', undefined, undefined, '/tmp/project-a');
    addMessage(session.id, 'user', 'How should 中文搜索 work?');
    addMessage(session.id, 'assistant', 'Use predictable literal matching.');
    addMessage(session.id, 'assistant', 'Another search match.');

    const found = searchActiveSessions('search');
    assert.equal(found.results.length, 1);
    assert.equal(found.results[0].sessionId, session.id);
    assert.equal(found.results[0].matchCount, 1);
    assert.ok(found.results[0].messageId);
  });

  it('boosts title matches and supports CJK substrings', () => {
    const titleMatch = createSession('搜索重构');
    addMessage(titleMatch.id, 'user', 'unrelated');
    const bodyMatch = createSession('Other session');
    addMessage(bodyMatch.id, 'user', '讨论搜索重构的细节');

    const found = searchActiveSessions('搜索');
    assert.equal(found.results[0].sessionId, titleMatch.id);
    assert.ok(found.results.some((result) => result.sessionId === bodyMatch.id));
  });

  it('excludes archived, hidden, and hidden messages', () => {
    const archived = createSession('Archived searchable');
    addMessage(archived.id, 'user', 'needle');
    updateSessionStatus(archived.id, 'archived');
    const hiddenSession = createSession('Hidden searchable', undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
    addMessage(hiddenSession.id, 'user', 'needle');
    const visible = createSession('Visible');
    const hiddenMessage = addMessage(visible.id, 'user', 'needle');
    getDb().prepare('UPDATE messages SET hidden = 1 WHERE id = ?').run(hiddenMessage.id);

    const found = searchActiveSessions('needle');
    assert.ok(!found.results.some((result) => result.sessionId === archived.id));
    assert.ok(!found.results.some((result) => result.sessionId === hiddenSession.id));
    assert.ok(!found.results.some((result) => result.sessionId === visible.id));
  });

  it('returns chronological in-session matches and a total', () => {
    const session = createSession('Chronological');
    const first = addMessage(session.id, 'user', 'match one');
    const second = addMessage(session.id, 'assistant', 'match two');
    const found = searchSessionMessages(session.id, 'match');
    assert.equal(found.total, 2);
    assert.deepEqual(found.results.map((result) => result.messageId), [first.id, second.id]);
  });

  after(() => {
    closeDb();
    if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR;
    else process.env.ZERONE_DATA_DIR = originalDataDir;
    fs.rmSync(testDir, { recursive: true, force: true });
  });
});
