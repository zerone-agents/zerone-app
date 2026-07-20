import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  closeDb,
  createSession,
  getAllSessions,
  getArchivedSessions,
  getSession,
  updateSessionPinned,
  updateSessionStatus,
} from '../../lib/db';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-session-archive-'));
process.env.ZERONE_DATA_DIR = tmpDir;

before(() => {
  closeDb();
});

after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('active and archived session queries exclude the other status', () => {
  const active = createSession('Active session');
  const archived = createSession('Archived session');
  updateSessionStatus(archived.id, 'archived');

  assert.deepEqual(getAllSessions().map((session) => session.id), [active.id]);
  assert.deepEqual(getArchivedSessions().map((session) => session.id), [archived.id]);
});

test('archiving a pinned session clears its pin', () => {
  const session = createSession('Pinned session');
  updateSessionPinned(session.id, true);

  updateSessionStatus(session.id, 'archived');

  assert.equal(getSession(session.id)?.status, 'archived');
  assert.equal(getSession(session.id)?.pinned, false);
});
