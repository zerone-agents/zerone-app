import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { GET, PUT } from '../../app/api/settings/app/route';
import { closeDb } from '../../lib/db/connection';
import { createSession, getSession, getSetting, updateSessionStatus, deleteSession } from '../../lib/db';
import { getSessionRestorePath, LAST_ACTIVE_SESSION_KEY, parseSidebarNavigationState, SIDEBAR_STATE_KEY } from '../../lib/navigation-state';
import { persistNavigationSettings } from '../../lib/navigation-state-client';

test('navigation settings survive database reopen and a different origin port', async () => {
  const session = createSession('Restore me');
  const sidebar = { collapsedProjects: ['/closed'], expandedProjects: ['/open'], sectionCollapsed: { projects: false, chats: true } };
  const settings = { [SIDEBAR_STATE_KEY]: JSON.stringify(sidebar), [LAST_ACTIVE_SESSION_KEY]: session.id };
  const response = await PUT(new NextRequest('http://127.0.0.1:31001/api/settings/app', {
    method: 'PUT', body: JSON.stringify({ settings }), headers: { 'Content-Type': 'application/json' },
  }));
  assert.equal(response.status, 200);
  closeDb();
  const restored = await (await GET()).json();
  assert.deepEqual(parseSidebarNavigationState(restored.settings[SIDEBAR_STATE_KEY]), sidebar);
  const id = getSetting(LAST_ACTIVE_SESSION_KEY)!;
  assert.equal(getSessionRestorePath(getSession(id)), `/chat/${session.id}`);
  updateSessionStatus(id, 'archived');
  assert.equal(getSessionRestorePath(getSession(id)), '/chat');
  deleteSession(id);
  assert.equal(getSessionRestorePath(getSession(id)), '/chat');
});

test('missing or malformed sidebar state is ignored, empty saved state is preserved', () => {
  for (const raw of [undefined, '', 'null', '{', JSON.stringify({ collapsedProjects: [3] })]) {
    assert.equal(parseSidebarNavigationState(raw), undefined);
  }
  const empty = { collapsedProjects: [], expandedProjects: [], sectionCollapsed: {} };
  assert.deepEqual(parseSidebarNavigationState(JSON.stringify(empty)), empty);
  assert.equal(getSessionRestorePath({ id: 'hidden', status: 'active', hidden: true }), '/chat');
});

test('rapid navigation writes stay ordered and recover after a failed save', async () => {
  const originalFetch = globalThis.fetch;
  const writes: string[] = [];
  let finishFirst!: () => void;
  const blocked = new Promise<void>(resolve => { finishFirst = resolve; });
  globalThis.fetch = async (_url, init) => {
    const value = JSON.parse(String(init?.body)).settings[LAST_ACTIVE_SESSION_KEY];
    writes.push(value);
    if (value === 'first') await blocked;
    return new Response(null, { status: value === 'first' ? 500 : 200 });
  };
  try {
    const first = persistNavigationSettings({ [LAST_ACTIVE_SESSION_KEY]: 'first' }).catch(() => {});
    const second = persistNavigationSettings({ [LAST_ACTIVE_SESSION_KEY]: 'second' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes, ['first']);
    finishFirst();
    await Promise.all([first, second]);
    assert.deepEqual(writes, ['first', 'second']);
  } finally {
    finishFirst();
    globalThis.fetch = originalFetch;
  }
});
