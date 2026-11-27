import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installCloudSyncSchema } from '../../lib/sync/v2/schema';
import { getSourceId, readSyncState } from '../../lib/sync/v2/state';
import { withSyncChanges } from '../../lib/sync/v2/changes';

function fixture() {
  const db = new Database(':memory:');
  installCloudSyncSchema(db);
  db.exec('CREATE TABLE effects(value TEXT)');
  return db;
}

test('nested touches increment each session once and new unknown sessions remain pending', () => {
  const db = fixture();
  try {
    withSyncChanges(db, changes => {
      changes.touch('a');
      withSyncChanges(db, inner => { inner.touch('a'); inner.touch('b'); });
    });
    assert.deepEqual(readSyncState(db, 'a'), { sourceId: getSourceId(db), version: '1', origin: 'pending', deleted: false });
    withSyncChanges(db, changes => { changes.touch('a'); changes.touch('a'); });
    assert.equal(readSyncState(db, 'a')?.version, '2');
    assert.equal(readSyncState(db, 'b')?.version, '1');
  } finally { db.close(); }
});

test('outer failure and caught inner failure roll back writes and touches', () => {
  const db = fixture();
  try {
    assert.throws(() => withSyncChanges(db, changes => {
      db.exec("INSERT INTO effects VALUES ('bad')"); changes.touch('a'); throw new Error('abort');
    }), /abort/);
    assert.equal(readSyncState(db, 'a'), undefined);
    withSyncChanges(db, changes => {
      changes.touch('a');
      assert.throws(() => withSyncChanges(db, inner => {
        db.exec("INSERT INTO effects VALUES ('bad')"); inner.touch('b'); throw new Error('inner');
      }), /inner/);
    });
    assert.equal(readSyncState(db, 'a')?.version, '1');
    assert.equal(readSyncState(db, 'b'), undefined);
    assert.deepEqual(db.prepare('SELECT * FROM effects').all(), []);
  } finally { db.close(); }
});

test('overflow rolls back business writes and all other version increments', () => {
  const db = fixture();
  try {
    withSyncChanges(db, changes => changes.touch('max'));
    db.prepare('UPDATE cloud_sync_sessions SET current_version=?').run(BigInt('9223372036854775807'));
    assert.throws(() => withSyncChanges(db, changes => {
      db.exec("INSERT INTO effects VALUES ('bad')"); changes.touch('other'); changes.touch('max');
    }), /version/i);
    assert.equal(readSyncState(db, 'max')?.version, '9223372036854775807');
    assert.equal(readSyncState(db, 'other'), undefined);
    assert.deepEqual(db.prepare('SELECT * FROM effects').all(), []);
  } finally { db.close(); }
});

test('unmanaged transactions, async callbacks and escaped touch handles are rejected', () => {
  const db = fixture();
  try {
    assert.throws(() => db.transaction(() => withSyncChanges(db, () => {}))(), /outermost/i);
    assert.throws(() => withSyncChanges(db, async () => {}), /synchronous/i);
    let touch: (id: string) => void = () => {};
    withSyncChanges(db, changes => { touch = changes.touch; });
    assert.throws(() => touch('late'), /inactive/i);
    assert.equal(readSyncState(db, 'late'), undefined);
  } finally { db.close(); }
});

test('two database connections advance from committed state without losing versions', () => {
  const dir = mkdtempSync(join(tmpdir(),'sync-changes-'));
  const first = new Database(join(dir,'db.sqlite'));
  const second = new Database(join(dir,'db.sqlite'));
  try {
    installCloudSyncSchema(first);
    withSyncChanges(first, changes => changes.touch('s'));
    withSyncChanges(second, changes => changes.touch('s'));
    withSyncChanges(first, changes => changes.touch('s'));
    assert.equal(readSyncState(second,'s')?.version, '3');
    first.prepare("UPDATE cloud_sync_sessions SET deleted=1 WHERE app_session_id='s'").run();
    assert.throws(() => withSyncChanges(second, changes => changes.touch('s')), /deleted/i);
    assert.equal(readSyncState(first,'s')?.version, '3');
  } finally { first.close(); second.close(); rmSync(dir,{recursive:true,force:true}); }
});
