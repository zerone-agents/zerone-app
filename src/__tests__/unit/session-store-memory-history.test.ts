import assert from 'node:assert/strict';
import test from 'node:test';
import { getDb, closeDb } from '../../lib/db';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { FileMemoryProvider } from '../../lib/memory/file-provider';

test('memory history reads SDK messages in order with date and limit filters', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id,title) VALUES ('memory-history','History')");
  try {
    const first = await appendAppMessage('memory-history', 'user', 'SDK first');
    await appendAppMessage('memory-history', 'assistant', 'SDK second');
    const provider = new FileMemoryProvider();
    const messages = await provider.getMessages('memory-history');
    assert.deepEqual(messages.map(message => message.content), ['SDK first', 'SDK second']);
    assert.equal(messages[0].id, first.id);
    const sessions = await provider.listSessions();
    assert.equal(sessions.find(session => session.id === 'memory-history')?.messageCount, 2);
    assert.deepEqual(await provider.getMessages('memory-history', { limit: 1 }), [messages[0]]);
    assert.deepEqual(await provider.getMessages('memory-history', { dateFrom: '9999-01-01' }), []);
    assert.deepEqual(await provider.getMessages('memory-history', { dateTo: '0001-01-01' }), []);
  } finally { closeDb(); }
});
