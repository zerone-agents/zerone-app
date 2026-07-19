import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { closeDb, createSession } from '../../lib/db';
import { syncOnce } from '../../lib/sync/sync-engine';

const originalDataDir = process.env.ZERONE_DATA_DIR;
const originalFetch = globalThis.fetch;
let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-sync-model-selection-'));
  process.env.ZERONE_DATA_DIR = tmpDir;
  closeDb();
});

afterEach(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR;
  else process.env.ZERONE_DATA_DIR = originalDataDir;
  globalThis.fetch = originalFetch;
});

test('pushes the stable model selection ID for a duplicate model alias', async () => {
  const session = createSession(
    'Kimi K3 1M',
    'kimi-k3',
    undefined,
    undefined,
    undefined,
    'kimi-provider',
    undefined,
    undefined,
    undefined,
    'kimi-k3-2',
  );
  let payload: unknown;
  globalThis.fetch = (async (_input, init) => {
    payload = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({
      success: true,
      synced_sessions: 1,
      skipped_sessions: 0,
      synced_messages: 0,
      conflicts: [],
    }));
  }) as typeof fetch;

  const result = await syncOnce('token', 'https://console.example.com');

  assert.deepEqual(result, { success: true, stopped: false });
  assert.deepEqual(payload, {
    sessions: [{
      id: session.id,
      title: 'Kimi K3 1M',
      created_at: session.created_at,
      updated_at: session.updated_at,
      model: 'kimi-k3',
      model_selection_id: 'kimi-k3-2',
      system_prompt: '',
      status: 'active',
      mode: 'code',
      provider_id: 'kimi-provider',
      agent_id: '',
      permission_profile: 'default',
      hidden: false,
      extra_directories: '[]',
      is_user_bound: false,
      messages: [],
    }],
  });
});
