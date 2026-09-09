import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDb, closeDb } from '../src/lib/db/connection';
import { resetStaleRuntimeState } from '../src/lib/db/locks';
import { StreamGenerationStore } from '../src/lib/db/stream-generations';
import { StreamRegistry } from '../src/lib/stream-registry';
import { StreamSyncServer } from '../src/lib/live-stream/sync-server';
import { LiveStreamSync } from '../src/lib/live-stream/sync-client';

/** Isolated startup/replay regression. Never opens the user's DB. */
async function main() {
  process.env.ZERONE_DATA_DIR = mkdtempSync(join(tmpdir(), 'zerone-restart-repro-'));
  const db = getDb();
  db.prepare("INSERT INTO chat_sessions(id, runtime_status) VALUES ('restart-fixture', 'running')").run();
  const store = new StreamGenerationStore(db);
  store.registerStreamGeneration('restart-fixture', 'uncommitted-generation', Date.now());
  // The new process runs this startup recovery, with no old in-memory registry.
  resetStaleRuntimeState();
  const registry = new StreamRegistry();
  let catchups = 0, resets = 0;
  const server = new StreamSyncServer(registry, { readyState: 1, bufferedAmount: 0,
    send(serialized, callback) {
      const frame = JSON.parse(serialized);
      if (frame.type === 'stream.resync-required') resets++;
      queueMicrotask(() => sync.acceptData(frame));
      callback();
    },
  }, () => { throw new Error('Unexpected transport failure'); });
  const sync = new LiveStreamSync({ sendControl() {}, sendData(message) {
    const request = JSON.parse(JSON.stringify(message));
    if (request.type === 'stream.catchup') catchups++;
    queueMicrotask(() => server.handle(request));
  }, onView() {}, onSummary() {}, onNotification() {}, reconcile: async proof => proof });
  try {
    sync.setSessions(['restart-fixture']); sync.setForeground('restart-fixture'); sync.dataOpened();
    sync.acceptControl(store.listGenerationInventory('restart-fixture'));
    await new Promise(resolve => setTimeout(resolve, 750));
    const inventory = store.listGenerationInventory('restart-fixture');
    const evidence = { runtimeStatus: db.prepare("SELECT runtime_status FROM chat_sessions WHERE id = 'restart-fixture'").get(),
      generationState: inventory.activeGeneration?.state, catchups, resets,
      retainedDocument: sync.hasGenerations('restart-fixture'), dataDir: process.env.ZERONE_DATA_DIR };
    console.log(JSON.stringify(evidence, null, 2));
    assert.equal(catchups, 0, 'A permanently missing generation must not keep requesting replay after server restart');
    assert.equal(resets, 0);
    assert.equal(inventory.activeGeneration?.state, 'interrupted');
    assert.equal(sync.getDocument({ sessionId: 'restart-fixture', generationId: 'uncommitted-generation' })?.view().phase, 'error');
  } finally { sync.dispose(); server.dispose(); registry.dispose(); closeDb(); }
}
void main();
