import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { readAppHistorySnapshot } from '../../lib/session-store/app-history';
import { recordCompactFailure, readSessionEvents } from '../../lib/session-store/events';
import type { Message } from '../../types';

// Bundle the actual component graph in memory: Node cannot import its CSS and
// ESM-only presentation dependencies directly. No UI components are mocked.
async function loadRenderer(): Promise<(messages: Message[]) => string> {
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createElement } from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { StreamingMessage } from './src/components/chat/StreamingMessage';
      import { I18nContext } from './src/components/layout/I18nProvider';
      import { translate } from './src/i18n';
      export function render(messages) {
        return renderToStaticMarkup(createElement(I18nContext.Provider, { value: {
          locale: 'en', setLocale() {}, t: (key, params) => translate('en', key, params),
        } }, ...messages.filter(message => message.role === 'assistant').map(message =>
          createElement(StreamingMessage, { key: message.id, content: message.content,
            isStreaming: false, showActions: false, workProcessBlocksEnabled: true }))));
      }
    ` },
    bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
    external: ['react', 'react-dom/server', 'react/jsx-runtime'], loader: { '.css': 'empty' },
  });
  const loaded = { exports: {} as { render: (messages: Message[]) => string } };
  new Function('module', 'exports', 'require', outputFiles[0].text)(loaded, loaded.exports, createRequire(import.meta.url));
  return loaded.exports.render;
}

test('persisted automatic compact failure renders one completed work region rather than a separate region', async t => {
  const db = new Database(':memory:'); initDb(db); t.after(() => db.close());
  db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','sdk'); INSERT INTO sdk_session_bindings VALUES ('sdk','app','sdk')");
  const store = createTestSessionStore(db);
  await store.commit('sdk', prepareOperation('sdk', { kind: 'checkpoint', expectedRevision: null, changeSet: {
    kind: 'checkpoint', branchId: 'b', newRecords: [
      { recordId: 'u', actor: { kind: 'main' }, message: { id: 'u', role: 'user', content: 'Question', timestamp: '2026-12-10T00:00:00.000Z' } },
      { recordId: 'a', actor: { kind: 'main' }, message: { id: 'a', role: 'assistant', content: 'Before failure', timestamp: '2026-12-10T00:00:01.000Z' } },
      { recordId: 'z', actor: { kind: 'main' }, message: { id: 'z', role: 'assistant', content: 'After failure', timestamp: '2026-12-10T00:00:03.000Z' } },
    ],
  } }));
  for (const [ordinal, id] of ['u', 'a', 'z'].entries()) {
    db.prepare('INSERT INTO sdk_generation_records VALUES (?,?,?,?,?,?)').run('app', 'generation', ordinal, 'sdk', 'b', id);
  }
  const before = readAppHistorySnapshot(db, 'app')!;
  recordCompactFailure(db, 'app', 'generation', 'provider 400', { createdAt: '2026-12-10T00:00:02.000Z' });
  const split = [...before.messages, ...readSessionEvents(db, 'app')];
  const restored = readAppHistorySnapshot(db, 'app')!;
  const render = await loadRenderer();
  const regions = (messages: Message[]) => (render(messages).match(/Work completed/g) ?? []).length;
  assert.equal(regions(split), 2, 'the old standalone event shape reproduces the extra work region');
  assert.equal(regions(restored.messages), 1, 'actual history projection renders only the original work region');
  assert.deepEqual(JSON.parse(restored.messages[1].content).map((block: { type: string }) => block.type),
    ['text', 'compact', 'text'], 'the failed attempt remains between its surrounding output');
});
