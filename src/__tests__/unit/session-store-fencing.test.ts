import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { createSQLiteSessionStore } from '../../lib/session-store/sqlite-store';
import { acquireRootLease, renewRootLease, releaseRootLease } from '../../lib/session-store/leases';
import { advanceRecyclingWatermark, getCommitUpperBound } from '../../lib/session-store/receipts';

test('expired root cannot renew or write, and old release cannot remove its replacement', async () => {
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');installSessionStoreSchema(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO sdk_session_bindings VALUES ('s','app','s')");
  let now=100;
  const store=createSQLiteSessionStore(db,{now:()=>now,authorization:'required',receiptRetentionMs:10});
  try {
    const a=acquireRootLease(db,'s','A',10,() => now);
    await store.commit('s',prepareOperation('s',{kind:'register',ownership:{rootSessionId:'s'}},{auth:a.auth}));
    now=111;
    assert.throws(()=>renewRootLease(db,a,10,() => now),/fencing/i);
    for(const kind of ['register','save-todos','delete'] as const){
      const p=prepareOperation('s',kind==='register'?{kind,ownership:{rootSessionId:'s'}}:kind==='save-todos'?{kind,todos:[]}:{kind},{auth:a.auth});
      await assert.rejects(kind==='save-todos'?store.saveTodos('s',p):kind==='delete'?store.deleteSession('s',p):store.commit('s',p),/fencing/i);
    }
    const b=acquireRootLease(db,'s','B',100,() => now);assert.ok(b.auth.epoch>a.auth.epoch);
    releaseRootLease(db,a);
    await assert.rejects(store.saveTodos('s',prepareOperation('s',{kind:'save-todos',todos:[]},{auth:a.auth})),/fencing/i);
    await store.saveTodos('s',prepareOperation('s',{kind:'save-todos',todos:[]},{auth:b.auth}));
    assert.throws(()=>advanceRecyclingWatermark(db,getCommitUpperBound(db)+1),/upper bound/);
  }finally{db.close();}
});

test('a root cannot renew after its deadline while queued behind another SQLite writer', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { Worker } = await import('node:worker_threads');
  const dir = mkdtempSync(join(tmpdir(), 'lease-contention-'));
  const path = join(dir, 'test.sqlite');
  const db = new Database(path);
  const flag = new Int32Array(new SharedArrayBuffer(4));
  let writer: InstanceType<typeof Worker> | undefined;
  try {
    installSessionStoreSchema(db);
    db.exec("INSERT INTO sdk_session_bindings VALUES ('s','app','s')");
    const grant = acquireRootLease(db, 's', 'owner', 10, () => 100);
    writer = new Worker(`
      const { workerData, parentPort } = require('node:worker_threads');
      const db = new (require(workerData.module))(workerData.path);
      db.exec('BEGIN IMMEDIATE');
      parentPort.postMessage('locked');
      Atomics.wait(workerData.flag, 0, 0);
      Atomics.store(workerData.flag, 0, 2);
      db.exec('COMMIT');
      db.close();
    `, { eval: true, workerData: { path, module: require.resolve('better-sqlite3'), flag } });
    await new Promise<void>((resolve, reject) => {
      writer!.once('message', () => resolve());
      writer!.once('error', reject);
    });
    // The owning connection advances the test clock before releasing its lock.
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
    assert.throws(() => renewRootLease(db, grant, 10, () => {
      assert.ok(db.inTransaction);
      return Atomics.load(flag, 0) === 2 ? 111 : 100;
    }), /fencing/);
  } finally {
    await writer?.terminate();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
