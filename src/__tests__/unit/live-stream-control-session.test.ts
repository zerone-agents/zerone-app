import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { StreamControlSession } from '../../lib/live-stream/control-session';
import type { StreamGenerationInventory, StreamReconciledAck, StreamSignal, StreamPersisted, StreamSummarySnapshot, StreamSummarySync } from '../../lib/live-stream/protocol';

describe('live stream control session', () => {
  let db: Database.Database;
  let store: StreamGenerationStore;
  let control: StreamControlSession;
  let messages: Array<StreamGenerationInventory | StreamReconciledAck | StreamSignal | StreamPersisted | StreamSummarySnapshot | StreamSummarySync>;
  beforeEach(() => {
    db = new Database(':memory:');
    initDb(db);
    db.prepare("INSERT INTO chat_sessions(id) VALUES ('s')").run();
    store = new StreamGenerationStore(db);
    messages = [];
    control = new StreamControlSession(store, message => {
      assert.equal(db.inTransaction, false);
      messages.push(message);
    });
  });
  afterEach(() => { control.dispose(); db.close(); });
  const subscribe = { type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: ['s'] };
  it('reconstructs interruption notifications from durable inventory with a fresh delivery deadline', () => {
    store.registerStreamGeneration('s', 'a', 1);
    store.interruptUncommittedGenerations(100);
    control.handle(subscribe);
    const signal = messages.find(m => m.type === 'stream.signal');
    assert.ok(signal && signal.type === 'stream.signal');
    assert.equal(signal.kind, 'failed');
    assert.equal(signal.reason, 'server-restart');
    assert.equal(signal.emittedAt, 100);
    assert.ok(signal.deliveryDeadlineAt > Date.now());
    assert.equal(messages.some(m => m.type === 'stream.persisted'), false);
    control.dispose(); messages.length = 0;
    control = new StreamControlSession(new StreamGenerationStore(db), message => messages.push(message));
    control.handle(subscribe);
    assert.equal(messages.find(m => m.type === 'stream.signal')?.eventId, signal.eventId);
  });

  it('pushes lifecycle revisions and rediscovers old persisted generations on reconnect', () => {
    assert.equal(control.handle(subscribe), true);
    store.registerStreamGeneration('s', 'a', 1);
    store.markGenerationTerminal('s', 'a', 10);
    store.commitGenerationMessages({ sessionId: 's', generationId: 'a', committedThroughSeq: 10, commitToken: 'token' }, () => []);
    store.registerStreamGeneration('s', 'b', 2);
    assert.deepEqual(messages.filter(m => m.type === 'stream.generation-inventory').map(m => m.inventoryRevision), [0, 1, 2, 3, 4]);
    const persistedIndex = messages.findIndex(m => m.type === 'stream.persisted');
    assert.equal((messages[persistedIndex - 1] as StreamGenerationInventory).inventoryRevision, 3);
    control.dispose();
    messages = [];
    control = new StreamControlSession(new StreamGenerationStore(db), message => messages.push(message));
    control.handle(subscribe);
    const inventory = messages[0] as StreamGenerationInventory;
    assert.equal(inventory.activeGeneration?.generationId, 'b');
    assert.equal(inventory.unreconciledGenerations[0].persistedProof?.commitToken, 'token');
    const reconcile = { type: 'stream.reconciled', sessionId: 's', generationId: 'a', commitToken: 'token' };
    control.handle(reconcile);
    const ack = messages.at(-1);
    control.handle(reconcile);
    assert.deepEqual(messages.at(-1), ack);
    assert.equal(store.listGenerationInventory('s').activeGeneration?.generationId, 'b');
    assert.deepEqual(store.listGenerationInventory('s').unreconciledGenerations, []);
  });

  it('replaces subscriptions, validates before mutation, and releases listeners on close', () => {
    assert.equal(control.handle({ ...subscribe, protocolVersion: 1 }), false);
    assert.equal(messages.length, 0);
    control.handle(subscribe);
    assert.equal(control.handle({ ...subscribe, sessionIds: ['s', 123] }), false);
    store.registerStreamGeneration('s', 'a', 1);
    assert.equal(messages.length, 2);
    control.handle({ ...subscribe, sessionIds: [] });
    store.markGenerationTerminal('s', 'a', 10);
    assert.equal(messages.length, 2);
    assert.equal(control.handle({ type: 'stream.reconciled', sessionId: 's', generationId: 'a', commitToken: 'bad' }), false);
    control.handle(subscribe);
    control.dispose();
    store.registerStreamGeneration('s', 'b', 2);
    assert.equal(messages.length, 3);
    assert.equal(control.handle(subscribe), false);
  });
});
