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

test('starts compact as a registered stream without consuming the HTTP body as SSE', async () => {
  let requestedUrl = '';
  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return Response.json({ sessionId: 'compact-session', started: true });
  };

  await triggerCompact('compact-session', 'Compress context');

  assert.equal(requestedUrl, '/api/chat/compact');
  const active = getSessionSnapshot('compact-session');
  assert.equal(active?.phase, 'active');
  assert.equal(active?.statusText, 'Compressing context...');
});

test('preserves the localized no-history error from compact startup', async () => {
  globalThis.fetch = async () => Response.json(
    { error: 'NO_SDK_SESSION', code: 'compact.noHistory', compacted: false },
    { status: 400 },
  );

  await triggerCompact('empty-session');

  const failed = getSessionSnapshot('empty-session');
  assert.equal(failed?.phase, 'error');
  assert.equal(failed?.errorCode, 'compact.noHistory');
});
