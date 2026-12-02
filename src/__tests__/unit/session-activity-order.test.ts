import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { readSyncState } from '../../lib/sync/v2/state';
import { groupSessionsByProject } from '../../components/layout/chat-list-utils';
import type { ChatSession } from '../../types';

describe('session activity order', () => {
  let db: Database.Database;
  let store: StreamGenerationStore;
  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    initDb(db);
    const insert = db.prepare('INSERT INTO chat_sessions(id,working_directory,updated_at,pinned) VALUES (?,?,?,?)');
    insert.run('older', '/project', '2026-01-01 00:00:00', 0);
    insert.run('newer', '/project', '2026-01-02 00:00:00', 0);
    insert.run('pinned', '/project', '2026-01-01 00:00:00', 1);
    store = new StreamGenerationStore(db);
  });
  afterEach(() => db.close());

  function orderedSessions(): ChatSession[] {
    return db.prepare("SELECT * FROM chat_sessions WHERE hidden=0 AND status='active' ORDER BY pinned DESC,updated_at DESC").all() as ChatSession[];
  }

  it('moves a newly running conversation ahead within its project without moving pinned sessions', () => {
    assert.deepEqual(orderedSessions().map(session => session.id), ['pinned', 'newer', 'older']);
    store.registerStreamGeneration('older', 'generation', Date.parse('2026-01-03T00:00:00Z'));

    const sessions = orderedSessions();
    assert.deepEqual(sessions.map(session => session.id), ['pinned', 'older', 'newer']);
    const [project] = groupSessionsByProject(sessions.filter(session => !session.pinned), key => key);
    assert.deepEqual(project.sessions.map(session => session.id), ['older', 'newer']);
  });

  it('moves a finished conversation ahead of activity that happened while it was running', context => {
    store.registerStreamGeneration('older', 'generation', Date.parse('2026-01-03T00:00:00Z'));
    db.prepare("UPDATE chat_sessions SET updated_at='2026-01-04 00:00:00' WHERE id='newer'").run();
    context.mock.method(Date, 'now', () => Date.parse('2026-01-05T00:00:00Z'));

    store.markGenerationTerminal('older', 'generation', 7);

    assert.deepEqual(orderedSessions().map(session => session.id), ['pinned', 'older', 'newer']);
  });

  it('orders separate activities within the same second and leaves retries unchanged', context => {
    const start = Date.parse('2026-01-03T00:00:00.100Z');
    store.registerStreamGeneration('older', 'generation', start);
    store.registerStreamGeneration('newer', 'another', start + 100);
    assert.deepEqual(orderedSessions().map(session => session.id), ['pinned', 'newer', 'older']);

    context.mock.method(Date, 'now', () => start + 200);
    store.markGenerationTerminal('older', 'generation', 7);
    assert.deepEqual(orderedSessions().map(session => session.id), ['pinned', 'older', 'newer']);
    const beforeRetry = orderedSessions();
    const syncBeforeRetry = readSyncState(db, 'older');
    assert.equal(syncBeforeRetry?.version, '2');

    context.mock.method(Date, 'now', () => start + 5000);
    store.registerStreamGeneration('older', 'generation', start);
    store.markGenerationTerminal('older', 'generation', 7);
    assert.deepEqual(orderedSessions(), beforeRetry);
    assert.deepEqual(readSyncState(db, 'older'), syncBeforeRetry);
  });

  it('publishes updated activity with the committed inventory and rolls it back on failure', () => {
    let observed: string[] = [];
    store.subscribeInventory('older', () => { observed = orderedSessions().map(session => session.id); });
    db.exec(`CREATE TRIGGER reject_activity BEFORE UPDATE OF updated_at ON chat_sessions
      WHEN NEW.id='older' BEGIN SELECT RAISE(ABORT,'activity write rejected'); END`);
    assert.throws(() => store.registerStreamGeneration('older', 'generation', Date.parse('2026-01-03T00:00:00Z')), /activity write rejected/);
    assert.equal(store.listGenerationInventory('older').inventoryRevision, 0);
    assert.equal(readSyncState(db, 'older'), undefined);
    assert.deepEqual(observed, []);
    assert.deepEqual(orderedSessions().map(session => session.id), ['pinned', 'newer', 'older']);

    db.exec('DROP TRIGGER reject_activity');
    store.registerStreamGeneration('older', 'generation', Date.parse('2026-01-03T00:00:00Z'));
    assert.deepEqual(observed, ['pinned', 'older', 'newer']);
  });

  it('does not regress the activity clock or update unrelated sessions', context => {
    const initial = orderedSessions();
    store.registerStreamGeneration('older', 'generation', Date.parse('2025-12-31T23:59:59Z'));
    context.mock.method(Date, 'now', () => Date.parse('2025-12-31T23:59:59.500Z'));
    store.markGenerationTerminal('older', 'generation', 7);
    assert.deepEqual(orderedSessions(), initial);
    assert.equal(readSyncState(db, 'older'), undefined);
  });

  it('does not promote a conversation when a stale generation transition is rejected', context => {
    const start = Date.parse('2026-01-03T00:00:00Z');
    store.registerStreamGeneration('older', 'generation', start);
    store.registerStreamGeneration('newer', 'another', start + 1000);
    store.interruptUncommittedGenerations(start + 2000);
    const sessions = orderedSessions();
    const sync = readSyncState(db, 'older');
    context.mock.method(Date, 'now', () => start + 3000);

    assert.throws(() => store.markGenerationTerminal('older', 'generation', 7), /Interrupted generation/);
    assert.deepEqual(orderedSessions(), sessions);
    assert.deepEqual(readSyncState(db, 'older'), sync);
  });
});
