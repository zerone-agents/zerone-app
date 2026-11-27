import test from 'node:test';
import Database from 'better-sqlite3';
import { runSessionStoreConformance } from '@zerone-agent/agent-sdk/store';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { createTestSessionStore } from './helpers/session-store-fixture';

test('SQLite implements the SDK P1 conformance contract', async () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  installSessionStoreSchema(db);
  try {
    const store = createTestSessionStore(db);
    await runSessionStoreConformance(store, { phases: ['p1'] });
  } finally { db.close(); }
});
