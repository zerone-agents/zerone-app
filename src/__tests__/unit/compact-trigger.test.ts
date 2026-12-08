import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { triggerCompact } from '../../lib/compact-trigger';
import {
  clearSessionStreamStore,
  getSessionSnapshot,
} from '../../lib/session-stream-store';
import { getStreamsMap } from '../../lib/stream-session-manager/stream-blocks';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  clearSessionStreamStore();
  getStreamsMap().clear();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const stream of getStreamsMap().values()) {
    if (stream.gcTimer) clearTimeout(stream.gcTimer);
  }
  getStreamsMap().clear();
  clearSessionStreamStore();
});

test('starts compact as a registered typed runtime stream', async () => {
  let requestedUrl = '';
  let requestedBody: unknown;
  globalThis.fetch = async (input, init) => {
    requestedUrl = String(input);
    requestedBody = JSON.parse(String(init?.body));
    return Response.json({ sessionId: 'compact-session', started: true });
  };

  const started = await triggerCompact('compact-session', 'Compress context', 'compact-command:first');

  assert.equal(requestedUrl, '/api/chat/compact');
  assert.deepEqual(requestedBody, {
    sessionId: 'compact-session', displayMessage: 'Compress context', clientMessageId: 'compact-command:first',
  });
  assert.equal(started, true);
  const active = getSessionSnapshot('compact-session');
  assert.equal(active?.phase, 'active');
  assert.equal(active?.statusText, 'Compressing context...');
});

test('preserves the localized no-history error from compact startup', async () => {
  globalThis.fetch = async () => Response.json(
    { error: 'NO_SDK_SESSION', code: 'compact.noHistory', compacted: false },
    { status: 400 },
  );

  const started = await triggerCompact('empty-session');

  assert.equal(started, false);
  const failed = getSessionSnapshot('empty-session');
  assert.equal(failed?.phase, 'error');
  assert.equal(failed?.errorCode, 'compact.noHistory');
});
