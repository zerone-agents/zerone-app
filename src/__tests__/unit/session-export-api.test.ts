import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { GET } from '../../app/api/chat/sessions/[id]/export/route';
import { getDb, closeDb } from '../../lib/db/connection';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { registerNativeFixtureSessions } from './native-session-fixture';

const request = (id: string, query = 'format=json') => GET(new NextRequest(`http://localhost/api/chat/sessions/${id}/export?${query}`), { params: Promise.resolve({ id }) });

test('export API downloads JSON and localized Markdown with safe Unicode filenames and no caching', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id,title) VALUES ('export-api','中文 / title')");
  registerNativeFixtureSessions(db);
  try {
    await appendAppMessage('export-api', 'user', '  original question\n');
    await appendAppMessage('export-api', 'assistant', 'answer');
    const before = db.prepare('SELECT * FROM sdk_message_records ORDER BY record_id').all();
    const response = await request('export-api');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Content-Type')!, /application\/json/);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    const filename = decodeURIComponent(response.headers.get('Content-Disposition')!.split("UTF-8''")[1]);
    assert.equal(filename, 'conversation-中文 _ title.json');
    const json = await response.json();
    assert.equal(json.messages.length, 2);
    assert.equal(json.messages[0].content[0].text, '  original question\n');
    assert.equal(json.session.id, 'export-api');
    const markdown = await request('export-api', 'format=markdown&locale=zh');
    assert.equal(markdown.status, 200);
    assert.match(markdown.headers.get('Content-Type')!, /text\/markdown/);
    const text = await markdown.text();
    assert.match(text, /original question/);
    assert.match(text, /answer/);
    assert.match(text, /附件/);
    assert.deepEqual(db.prepare('SELECT * FROM sdk_message_records ORDER BY record_id').all(), before);
  } finally { closeDb(); }
});

test('export API rejects unsupported parameters and missing sessions', async () => {
  try {
    for (const query of ['', 'format=html', 'format=json&locale=es']) {
      assert.equal((await request('missing', query)).status, 400);
    }
    assert.equal((await request('missing')).status, 404);
  } finally { closeDb(); }
});

test('export API does not silently fall back to legacy rows when SDK admission is unavailable', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id,title) VALUES ('export-legacy','legacy')");
  try {
    const response = await request('export-legacy');
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'SESSION_IMPORT_REQUIRED');
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  } finally { closeDb(); }
});
