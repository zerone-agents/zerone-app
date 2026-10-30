import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { getSourceId } from '../../lib/sync/v2/state';

test('target/account identity isolates binding, ack and sender leases without authorizing uploads', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON'); initDb(db);
    const target = db.prepare(`INSERT INTO cloud_sync_targets
      (target_key,server_identity,origin,tenant_id,user_id) VALUES (?,?,?,?,?)`);
    target.run('a','server','https://hub.example','tenant','alice');
    target.run('b','server','https://hub.example','tenant','bob');
    assert.throws(() => target.run('duplicate','server','https://hub.example','tenant','alice'), /UNIQUE/);
    assert.deepEqual(db.prepare('SELECT enabled,include_future FROM cloud_sync_targets WHERE target_key=?').get('a'), { enabled: 0, include_future: 0 });
    db.prepare(`INSERT INTO cloud_sync_sessions(app_session_id,source_id,current_version,origin)
      VALUES ('s',?,1,'native')`).run(getSourceId(db));
    const bind = db.prepare('INSERT INTO cloud_sync_bindings(target_key,app_session_id) VALUES (?,?)');
    bind.run('a','s'); bind.run('b','s');
    assert.throws(() => bind.run('missing','s'), /FOREIGN KEY/);
    const lease = db.prepare(`INSERT INTO cloud_sync_sender_leases
      (target_key,app_session_id,owner,epoch,expires_at) VALUES (?,'s','worker',1,100)`);
    lease.run('a'); lease.run('b');
    assert.throws(() => lease.run('a'), /UNIQUE/);
    assert.deepEqual(db.prepare('SELECT COUNT(*) AS n FROM cloud_sync_ack').get(), { n: 0 });
    initDb(db);
    assert.deepEqual(db.prepare('SELECT COUNT(*) AS n FROM cloud_sync_bindings').get(), { n: 2 });
  } finally { db.close(); }
});

test('ack identity and int64 versions survive chat purge without accepting invalid states', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON'); initDb(db);
    db.exec("INSERT INTO chat_sessions(id) VALUES ('s')");
    db.prepare(`INSERT INTO cloud_sync_sessions(app_session_id,source_id,current_version,origin)
      VALUES ('s',?,1,'native')`).run(getSourceId(db));
    db.exec(`INSERT INTO cloud_sync_targets(target_key,server_identity,origin,tenant_id,user_id)
      VALUES ('a','server','https://hub.example','tenant','alice');
      INSERT INTO cloud_sync_bindings(target_key,app_session_id) VALUES ('a','s')`);
    const ack = db.prepare(`INSERT INTO cloud_sync_ack
      (target_key,app_session_id,version,snapshot_id,digest,kind) VALUES ('a','s',?,'snapshot',?,'delete')`);
    assert.throws(() => ack.run(0, 'a'.repeat(64)), /CHECK/);
    assert.throws(() => ack.run('9223372036854775808', 'a'.repeat(64)), /CHECK/);
    assert.throws(() => ack.run(1, 'short'), /CHECK/);
    ack.run(BigInt('9223372036854775807'), 'a'.repeat(64));
    db.exec("DELETE FROM chat_sessions WHERE id='s'");
    assert.deepEqual(db.prepare('SELECT CAST(version AS TEXT) AS version,kind FROM cloud_sync_ack').get(), {
      version:'9223372036854775807', kind:'delete',
    });
  } finally { db.close(); }
});
