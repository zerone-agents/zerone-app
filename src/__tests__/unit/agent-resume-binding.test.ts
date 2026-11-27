import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { getDb, closeDb } from '../../lib/db/connection';
import { FileMemoryProvider } from '../../lib/memory/file-provider';
import { resolveAgentStreamConfig } from '../../lib/agent-client/resolve-config';

test('missing cwd does not erase the durable SDK identity or force a fresh conversation', async () => {
  const db = getDb();
  db.exec("INSERT INTO chat_sessions (id,sdk_session_id) VALUES ('resume-app','stable-sdk')");
  const events: string[] = [];
  try {
    const config = await resolveAgentStreamConfig({
      sessionId: 'resume-app', sdkSessionId: 'stable-sdk', prompt: 'continue',
      workingDirectory: path.join(process.env.ZERONE_DATA_DIR!, 'missing-cwd'),
    }, new FileMemoryProvider(), event => events.push(event.data));
    assert.equal(db.prepare("SELECT sdk_session_id FROM chat_sessions WHERE id='resume-app'").pluck().get(), 'stable-sdk');
    assert.equal(config.shouldResume, true);
    assert.equal(events.some(value => value.includes('resumeFallback')), false);
  } finally { closeDb(); }
});
