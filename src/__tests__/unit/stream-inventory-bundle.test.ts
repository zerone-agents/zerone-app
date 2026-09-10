import assert from 'node:assert/strict';
import { it } from 'node:test';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { StreamGenerationStore } from '../../lib/db/stream-generations';

function bundledStore(): typeof StreamGenerationStore {
  const { outputFiles } = buildSync({ entryPoints: [resolve('src/lib/db/stream-generations.ts')],
    bundle: true, write: false, platform: 'node', format: 'cjs' });
  const loaded = { exports: {} as { StreamGenerationStore: typeof StreamGenerationStore } };
  // Independent bundle evaluation in the same process, as Next instrumentation/routes do.
  new Function('module', 'exports', 'require', outputFiles[0].text)(loaded, loaded.exports, createRequire(import.meta.url));
  return loaded.exports.StreamGenerationStore;
}

it('publishes inventory across independent bundles on the same connection', () => {
  const db = new Database(':memory:');
  let stop = () => {};
  try {
    initDb(db);
    db.prepare("INSERT INTO chat_sessions(id) VALUES ('s')").run();
    const Observer = bundledStore();
    const revisions: number[] = [];
    stop = new Observer(db).subscribeInventory('s', value => revisions.push(value.inventoryRevision));
    new StreamGenerationStore(db).registerStreamGeneration('s', 'a', 1);
    assert.deepEqual(revisions, [1]);
    const oldStop = stop;
    oldStop();
    stop = new Observer(db).subscribeInventory('s', value => revisions.push(value.inventoryRevision));
    oldStop(); // Repeated cleanup must not remove the replacement subscription.
    new StreamGenerationStore(db).markGenerationTerminal('s', 'a', 2);
    assert.deepEqual(revisions, [1, 2]);
  } finally { stop(); db.close(); }
});

it('publishes committed lifecycle across connections and path aliases, but isolates other databases', () => {
  const directory = mkdtempSync(join(tmpdir(), 'stream-inventory-bundle-'));
  const writer = new Database(join(directory, 'state.sqlite'));
  let reader: Database.Database | undefined;
  const other = new Database(':memory:');
  const stops: (() => void)[] = [];
  try {
    initDb(writer); initDb(other);
    writer.prepare("INSERT INTO chat_sessions(id) VALUES ('s')").run();
    other.prepare("INSERT INTO chat_sessions(id) VALUES ('s')").run();
    symlinkSync(join(directory, 'state.sqlite'), join(directory, 'alias.sqlite'));
    reader = new Database(join(directory, 'alias.sqlite'));
    const Observer = bundledStore();
    const revisions: number[] = [];
    let unrelatedNotifications = 0;
    stops.push(new Observer(reader).subscribeInventory('s', value => {
      assert.equal(writer.inTransaction, false);
      revisions.push(value.inventoryRevision);
    }));
    stops.push(new Observer(other).subscribeInventory('s', () => { unrelatedNotifications++; }));
    const store = new StreamGenerationStore(writer);
    store.registerStreamGeneration('s', 'a', 1);
    store.markGenerationTerminal('s', 'a', 2);
    store.commitGenerationMessages({ sessionId: 's', generationId: 'a', committedThroughSeq: 2, commitToken: 'c' }, () => []);
    store.reconcileGeneration('s', 'a', 'c');
    assert.deepEqual(revisions, [1, 2, 3, 4]);
    assert.equal(unrelatedNotifications, 0);
    stops[0]();
    store.registerStreamGeneration('s', 'b', 3);
    assert.deepEqual(revisions, [1, 2, 3, 4]);
  } finally {
    stops.forEach(stop => stop()); reader?.close(); writer.close(); other.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
