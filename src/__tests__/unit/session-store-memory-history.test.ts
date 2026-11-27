import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import { getDb, closeDb } from '../../lib/db';
import { appendAppMessage, reviseAppMessage } from '../../lib/session-store/app-operations';
import { writeAnnotation } from '../../lib/session-store/annotations';
import { FileMemoryProvider } from '../../lib/memory/file-provider';

test('memory history reads SDK messages in order with date and limit filters', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id,title) VALUES ('memory-history','History')");
  registerNativeFixtureSessions(db);
  try {
    const first = await appendAppMessage('memory-history', 'user', 'SDK first');
    await appendAppMessage('memory-history', 'assistant', 'SDK second');
    const provider = new FileMemoryProvider();
    const messages = await provider.getMessages('memory-history');
    assert.deepEqual(messages.map(message => message.content), ['SDK first', 'SDK second']);
    assert.equal(messages[0].id, first.id);
    assert.equal((await provider.getLatestMessage('memory-history'))?.id, messages[1].id);
    assert.deepEqual(await provider.getMessagesAfterTime('memory-history', messages[1].createdAt), []);
    assert.deepEqual((await provider.getMessagesAfterTime('memory-history', '1970-01-01T00:00:00.000Z')).map(message => message.content), ['SDK first', 'SDK second']);
    const sessions = await provider.listSessions();
    assert.equal(sessions.find(session => session.id === 'memory-history')?.messageCount, 2);
    assert.deepEqual(await provider.getMessages('memory-history', { limit: 1 }), [messages[0]]);
    assert.deepEqual(await provider.getMessages('memory-history', { dateFrom: '9999-01-01' }), []);
    assert.deepEqual(await provider.getMessages('memory-history', { dateTo: '0001-01-01' }), []);
  } finally {
    db.prepare("UPDATE chat_sessions SET status='archived' WHERE id='memory-history'").run();
    closeDb();
  }
});

test('memory search uses current SDK records with BM25 and literal fallback', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('memory-search')");
  registerNativeFixtureSessions(db);
  try {
    const short = await appendAppMessage('memory-search', 'user', 'quartz');
    await appendAppMessage('memory-search', 'user', `quartz ${'ordinary '.repeat(80)}`);
    const cjk = await appendAppMessage('memory-search', 'user', '这里需要优化性能，进度 1/3');
    const provider = new FileMemoryProvider();
    assert.equal((await provider.search('quartz'))[0].messageId, short.id);
    assert.equal((await provider.search('优化'))[0].messageId, cjk.id);
    assert.equal((await provider.search('1/3'))[0].messageId, cjk.id);
    assert.deepEqual(await provider.search('quartz', { dateFrom: '9999-01-01' }), []);
    assert.deepEqual(await provider.search('quartz', { offset: 2 }), []);
    const revised = await reviseAppMessage('memory-search', cjk.sources[0], 'replacementword');
    assert.deepEqual(await provider.search('优化'), []);
    assert.equal((await provider.search('replacementword')).length, 1);
    writeAnnotation(db, 'memory-search', revised, { hidden: true });
    assert.deepEqual(await provider.search('replacementword'), []);
  } finally {
    db.prepare("UPDATE chat_sessions SET status='archived' WHERE id='memory-search'").run();
    closeDb();
  }
});

test('Dreaming reads recent visible SDK text without archived or hidden chats', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id,title) VALUES ('dream-a','A'),('dream-b','B'),('dream-hidden','Hidden'),('dream-archived','Archived')");
  registerNativeFixtureSessions(db);
  try {
    await appendAppMessage('dream-a', 'user', 'first');
    await new Promise(resolve => setTimeout(resolve, 5));
    await appendAppMessage('dream-b', 'assistant', JSON.stringify([
      { type: 'text', text: 'latest' },
      { type: 'tool_use', id: 't1', name: 'Read', input: { path: 'not conversation text' } },
    ]));
    await appendAppMessage('dream-hidden', 'user', 'hidden');
    await appendAppMessage('dream-archived', 'user', 'archived');
    db.exec("UPDATE chat_sessions SET hidden=1 WHERE id='dream-hidden'; UPDATE chat_sessions SET status='archived' WHERE id='dream-archived'");
    const provider = new FileMemoryProvider();
    assert.deepEqual((await provider.getRecentMessages(10)).map(message => message.content), ['latest', 'first']);
    assert.deepEqual((await provider.getRecentMessages(1)).map(message => message.content), ['latest']);
    assert.deepEqual(await provider.getRecentMessages(0), []);
  } finally { closeDb(); }
});
