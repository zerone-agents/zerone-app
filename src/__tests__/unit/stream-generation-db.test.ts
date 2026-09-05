import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDb } from '../../lib/db/migrations';
import { StreamGenerationStore } from '../../lib/db/stream-generations';

describe('stream generation database', () => {
  let db: Database.Database;
  let store: StreamGenerationStore;
  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    initDb(db);
    db.prepare("INSERT INTO chat_sessions(id) VALUES ('s')").run();
    store = new StreamGenerationStore(db);
  });
  afterEach(() => db.close());
  const proof = { sessionId: 's', generationId: 'a', committedThroughSeq: 10, commitToken: 'commit-a' };
  function terminal() {
    store.registerStreamGeneration('s', 'a', 1);
    store.markGenerationTerminal('s', 'a', 10);
  }
  function writeMessage(connection: Database.Database) {
    connection.prepare("INSERT INTO messages(id, session_id, role, content) VALUES ('m', 's', 'assistant', 'answer')").run();
    return ['m'];
  }
  it('retains A proof while B is active, with revisions stable on repeated reads', () => {
    terminal();
    store.commitGenerationMessages(proof, writeMessage);
    store.registerStreamGeneration('s', 'b', 2);
    const inventory = store.listGenerationInventory('s');
    assert.equal(inventory.inventoryRevision, 4);
    assert.equal(inventory.activeGeneration?.generationId, 'b');
    assert.equal(inventory.unreconciledGenerations[0].generationId, 'a');
    assert.deepEqual(store.listGenerationInventory('s'), inventory);
    assert.deepEqual(new StreamGenerationStore(db).readPersistedGeneration('s', 'a'), {
      proof, messageIds: ['m'], reconciledAt: null,
    });
  });
  it('rolls back messages, proof and revision when the writer fails', () => {
    terminal();
    assert.throws(() => store.commitGenerationMessages(proof, connection => {
      writeMessage(connection);
      throw new Error('disk write failed');
    }), /disk write failed/);
    assert.equal((db.prepare('SELECT count(*) AS n FROM messages').get() as { n: number }).n, 0);
    assert.equal(store.readPersistedGeneration('s', 'a'), null);
    assert.equal(store.listGenerationInventory('s').inventoryRevision, 2);
  });
  it('retries commit and reconciliation idempotently and rejects wrong tokens', () => {
    terminal();
    store.commitGenerationMessages(proof, writeMessage);
    store.commitGenerationMessages(proof, () => { throw new Error('must not rerun writer'); });
    assert.throws(() => store.reconcileGeneration('s', 'a', 'wrong'), /token/);
    const ack = store.reconcileGeneration('s', 'a', proof.commitToken);
    assert.deepEqual(store.reconcileGeneration('s', 'a', proof.commitToken), ack);
    assert.equal(store.listGenerationInventory('s').inventoryRevision, 4);
    assert.equal(store.listGenerationInventory('s').activeGeneration, null);
    assert.deepEqual(store.listGenerationInventory('s').unreconciledGenerations, []);
  });
  it('rejects mismatched terminal proof and nonlocal message associations', () => {
    terminal();
    assert.throws(() => store.commitGenerationMessages({ ...proof, committedThroughSeq: 9 }, writeMessage), /terminal/);
    assert.throws(() => store.commitGenerationMessages(proof, () => ['missing']), /message/);
    assert.equal(store.listGenerationInventory('s').inventoryRevision, 2);
  });
  it('old reconciliation cannot clear B and deletion cascades new tables', () => {
    terminal();
    store.commitGenerationMessages(proof, writeMessage);
    store.registerStreamGeneration('s', 'b', 2);
    store.reconcileGeneration('s', 'a', proof.commitToken);
    assert.equal(store.listGenerationInventory('s').activeGeneration?.generationId, 'b');
    db.prepare("DELETE FROM chat_sessions WHERE id = 's'").run();
    assert.equal(store.readPersistedGeneration('s', 'a'), null);
    assert.equal(store.listGenerationInventory('s').inventoryRevision, 0);
  });
  it('reopens persisted inventory without any registry or renderer state', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'stream-proof-'));
    try {
      terminal();
      store.commitGenerationMessages(proof, writeMessage);
      store.registerStreamGeneration('s', 'b', 2);
      await db.backup(join(directory, 'state.sqlite'));
      db.close();
      db = new Database(join(directory, 'state.sqlite'));
      initDb(db);
      store = new StreamGenerationStore(db);
      assert.equal(store.listGenerationInventory('s').inventoryRevision, 4);
      assert.equal(store.listGenerationInventory('s').activeGeneration?.generationId, 'b');
      assert.equal(store.listGenerationInventory('s').unreconciledGenerations[0].persistedProof?.commitToken, proof.commitToken);
      assert.deepEqual(store.readPersistedGeneration('s', 'a')?.messageIds, ['m']);
      store.reconcileGeneration('s', 'a', proof.commitToken);
      assert.equal(store.listGenerationInventory('s').inventoryRevision, 5);
    } finally {
      db.close();
      db = new Database(':memory:');
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
