import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, createSession, getDb } from '../../lib/db';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { FileMemoryProvider } from '../../lib/memory/file-provider';
import { MemoryStore } from '../../lib/memory/store';

let tempDir = '';

describe('CJK search fallback', () => {
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cjk-search-'));
    process.env.ZERONE_DATA_DIR = tempDir;
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
    delete process.env.ZERONE_DATA_DIR;
  });

  it('finds a Chinese substring in memory records', () => {
    const store = new MemoryStore();
    const record = store.create(
      { scope: 'global', content: '课程题：福特T型车售价约为当时美国同类车型的1/3。' },
      { actor: 'session' },
    );

    assert.equal(store.search('福特', ['global'])[0]?.id, record.id);
    assert.equal(store.search('T型车', ['global'])[0]?.id, record.id);
    assert.equal(store.search('福特T型车售价约为当时美国同类车型的1/3', ['global'])[0]?.id, record.id);
  });

  it('finds a Chinese substring in session messages', async () => {
    getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
    const session = createSession('CJK search');
    getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
    const message = await appendAppMessage(session.id, 'user', '课程题：福特T型车售价约为当时美国同类车型的1/3。');
    const provider = new FileMemoryProvider();

    assert.equal((await provider.search('福特'))[0]?.messageId, message.id);
    assert.equal((await provider.search('T型车'))[0]?.messageId, message.id);
    assert.equal((await provider.search('福特T型车售价约为当时美国同类车型的1/3'))[0]?.messageId, message.id);
  });
});
