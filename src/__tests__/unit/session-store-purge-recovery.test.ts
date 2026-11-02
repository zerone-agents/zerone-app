import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { spawnSync } from 'node:child_process';
import { purgeSDKScope } from '../../lib/session-store/purge';
import { lookupReceipt } from '../../lib/session-store/receipts';
import { createTestSessionStore } from './helpers/session-store-fixture';

test('purge resumes its original journaled root delete after its writer is killed and its lease expires', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'purge-resume-'));
  const path = join(directory, 'chat.db');
  let db = new Database(path);
  try {
    initDb(db);
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','root'); INSERT INTO sdk_session_bindings VALUES ('root','app','root')");
    await createTestSessionStore(db).commit('root', prepareOperation('root', {kind:'register', ownership:{rootSessionId:'root'}}));
    db.close();
    const crash = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=commonjs', '-e', `
      const Database = require('better-sqlite3');
      const { purgeSDKScope } = require('./src/lib/session-store/purge.ts');
      const db = new Database(process.argv[1]);
      db.function('crash_before_receipt', () => process.kill(process.pid, 'SIGKILL'));
      db.exec('CREATE TEMP TRIGGER crash BEFORE INSERT ON sdk_operation_receipts BEGIN SELECT crash_before_receipt(); END');
      purgeSDKScope(db, 'app').catch(error => { console.error(error); process.exitCode = 1; });
    `, path], { encoding: 'utf8', timeout: 10000 });
    assert.equal(crash.signal, 'SIGKILL', crash.stderr);
    db = new Database(path);
    const prepared = db.prepare("SELECT operation_id AS operationId, fingerprint FROM sdk_operation_journal WHERE state='prepared'").get() as {operationId:string;fingerprint:string};
    assert.equal(lookupReceipt(db, 'root', prepared.operationId).status, 'not-committed');
    await assert.rejects(purgeSDKScope(db, 'app'), /root busy/);
    const expiry = db.prepare("SELECT expires_at_ms FROM sdk_root_leases WHERE root_session_id='root'").pluck().get() as number;
    t.mock.method(Date, 'now', () => expiry);
    await purgeSDKScope(db, 'app');
    const result = lookupReceipt(db, 'root', prepared.operationId);
    assert.equal(result.status, 'committed');
    if (result.status === 'committed') assert.equal(result.receipt.fingerprint, prepared.fingerprint);
    assert.ok(db.prepare("SELECT deleted_at FROM sdk_sessions WHERE session_id='root'").pluck().get());
    await purgeSDKScope(db, 'app');
    assert.equal(db.prepare("SELECT count(*) FROM sdk_operation_journal WHERE session_id='root'").pluck().get(), 1);
  } finally { db.close(); rmSync(directory, {recursive:true, force:true}); }
});
