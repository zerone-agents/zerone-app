import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NextRequest } from 'next/server';

import {
  closeDb,
  getDb,
  getLastConversationConfig,
} from '../../lib/db';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const originalHome = process.env.HOME;

function makeRequest(url: string, init: ConstructorParameters<typeof NextRequest>[1]) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { NextRequest } = require('next/server') as typeof import('next/server');
  return new NextRequest(url, init);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-last-config-'));
  process.env.ZERONE_DATA_DIR = tmpDir;
  process.env.HOME = path.join(tmpDir, 'home');
  fs.mkdirSync(process.env.HOME, { recursive: true });
  closeDb();
});

afterEach(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR;
  else process.env.ZERONE_DATA_DIR = originalDataDir;
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
});

test('PUT replaces the single last conversation configuration row', async () => {
  const route = await import('../../app/api/chat/last-config/route');
  for (const agentId of ['agent-a', 'agent-b']) {
    const response = await route.PUT(makeRequest('http://localhost/api/chat/last-config', {
      method: 'PUT',
      body: JSON.stringify({
        agentId,
        providerId: `provider-${agentId}`,
        modelSelectionId: `selection-${agentId}`,
        model: `model-${agentId}`,
        effort: 'high',
        permissionProfile: 'relaxed',
      }),
    }));
    assert.equal(response.status, 200);
  }

  assert.equal((getDb().prepare('SELECT COUNT(*) AS count FROM last_conversation_config').get() as { count: number }).count, 1);
  assert.equal(getLastConversationConfig()?.agentId, 'agent-b');
  assert.equal(getLastConversationConfig()?.model, 'model-agent-b');
});

test('creating a visible user session updates the single snapshot', async () => {
  const route = await import('../../app/api/chat/sessions/route');
  const response = await route.POST(makeRequest('http://localhost/api/chat/sessions', {
    method: 'POST',
    body: JSON.stringify({
      agent_id: 'agent-a', provider_id: 'provider-a', model_selection_id: 'selection-a',
      model: 'model-a', effort: 'low', permission_profile: 'full_access',
    }),
  }));

  assert.equal(response.status, 201);
  assert.deepEqual(getLastConversationConfig(), {
    agentId: 'agent-a', providerId: 'provider-a', modelSelectionId: 'selection-a',
    model: 'model-a', effort: 'low', permissionProfile: 'full_access',
    updatedAt: getLastConversationConfig()?.updatedAt,
  });
});

test('changing any historical session selector replaces the snapshot', async () => {
  const sessionsRoute = await import('../../app/api/chat/sessions/route');
  const sessionRoute = await import('../../app/api/chat/sessions/[id]/route');
  const createdResponse = await sessionsRoute.POST(makeRequest('http://localhost/api/chat/sessions', {
    method: 'POST',
    body: JSON.stringify({
      agent_id: 'agent-a', provider_id: 'provider-a', model_selection_id: 'selection-a',
      model: 'model-a', effort: 'low', permission_profile: 'default',
    }),
  }));
  const created = await createdResponse.json() as { session: { id: string } };

  const response = await sessionRoute.PATCH(makeRequest(`http://localhost/api/chat/sessions/${created.session.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      agent_id: 'agent-b', provider_id: 'provider-b', model_selection_id: 'selection-b',
      model: 'model-b', effort: 'high', permission_profile: 'full_access',
    }),
  }), { params: Promise.resolve({ id: created.session.id }) });

  assert.equal(response.status, 200);
  assert.deepEqual(getLastConversationConfig(), {
    agentId: 'agent-b', providerId: 'provider-b', modelSelectionId: 'selection-b',
    model: 'model-b', effort: 'high', permissionProfile: 'full_access',
    updatedAt: getLastConversationConfig()?.updatedAt,
  });
});

test('hidden sessions never update the last configuration', async () => {
  const sessionsRoute = await import('../../app/api/chat/sessions/route');
  const sessionRoute = await import('../../app/api/chat/sessions/[id]/route');
  const createdResponse = await sessionsRoute.POST(makeRequest('http://localhost/api/chat/sessions', {
    method: 'POST',
    body: JSON.stringify({ agent_id: 'hidden-agent', model: 'hidden-model', hidden: true }),
  }));
  const created = await createdResponse.json() as { session: { id: string } };
  await sessionRoute.PATCH(makeRequest(`http://localhost/api/chat/sessions/${created.session.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ agent_id: 'other-hidden-agent' }),
  }), { params: Promise.resolve({ id: created.session.id }) });

  assert.equal(getLastConversationConfig(), undefined);
});

test('Relaxed mode survives session creation and profile changes', async () => {
  const sessions = await import('../../app/api/chat/sessions/route');
  const session = await import('../../app/api/chat/sessions/[id]/route');
  const response = await sessions.POST(makeRequest('http://localhost/api/chat/sessions', {
    method: 'POST',
    body: JSON.stringify({ agent_id: 'agent-a', permission_profile: 'relaxed' }),
  }));
  const { session: { id } } = await response.json();
  assert.equal(getLastConversationConfig()?.permissionProfile, 'relaxed');
  for (const permission_profile of ['default', 'relaxed']) {
    const patched = await session.PATCH(makeRequest(`http://localhost/api/chat/sessions/${id}`, {
      method: 'PATCH', body: JSON.stringify({ permission_profile }),
    }), { params: Promise.resolve({ id }) });
    assert.equal(patched.status, 200);
    assert.equal(getLastConversationConfig()?.permissionProfile, permission_profile);
  }
});
