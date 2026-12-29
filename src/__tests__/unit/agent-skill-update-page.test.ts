import assert from 'node:assert/strict';
import test from 'node:test';
import { Children, createElement, isValidElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import AgentsPage from '../../app/agents/page';
import { DialogContent } from '../../components/ui/dialog';
import { RestoreDefaultSkill } from '../../components/agents/RestoreDefaultSkill';
import { AgentSkillDialog } from '../../components/agents/AgentSkillDialog';
import { AppRouterContext } from '../../hooks/useAppRouter';
import type { AppRouter } from '../../lib/workspace-navigation/router-facade';
import { fetchAllAgents } from '../../lib/remote-agents';

// The renderer has no DOM portal. Inspect the actual dialog content passed to Radix.
function containsRestore(children: ReactNode): boolean {
  return Children.toArray(children).some(child => {
    if (!isValidElement<{ name?: string; children?: ReactNode }>(child)) return false;
    if (child.type === RestoreDefaultSkill) return child.props.name === 'removed';
    return containsRestore(child.props.children);
  });
}

test('activated Agent keeps configuration, chat and retry after cancel, directory conflict and download failure', async t => {
  const agent = { name: 'owner', isDefault: true, skills: ['bundle', 'removed'] };
  const meta = { name: 'bundle', type: 'expert', url: 'https://example.test/pkg.zip', fileHash: 'v2' };
  const globals = { IS_REACT_ACT_ENVIRONMENT: true, window: {
    confirm: () => false,
    electronAPI: { agents: { fetch: async (url: string) => ({
      ok: true, data: { success: true, data: url === '/api/v1/agents' ? { agents: [agent] }
        : url === '/api/v1/skills' ? null : meta },
    }) } },
  } };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  let outcome = 'cancel';
  let opened = 0;
  const chats: string[] = [];
  const router = { push: (url: string) => { chats.push(url); return true; } } as AppRouter;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agents/activation-states') return Response.json({ states: { owner: true } });
    if (url.endsWith('/initialize-skills')) return Response.json({});
    if (url === '/api/skills/check-installed') return Response.json({ skills: [
      { name: 'bundle', installed: true, hash: 'v1' }, { name: 'removed', uninstalled: true },
    ] });
    if (url === '/api/skills/install-cloud') {
      if (outcome === 'cancel') return Response.json({ legacyTargetId: 'old', directory: 'dir', backupRoot: 'backup' }, { status: 409 });
      return Response.json({}, { status: outcome === 'conflict' ? 409 : 502 });
    }
    if (url === '/api/agents/owner/skills') {
      opened++;
      return Response.json({
        skills: [],
        incomplete: outcome === 'failure',
        restorable: ['removed'],
        restorableTypes: { removed: 'expert' },
      });
    }
    throw new Error(url);
  });
  await fetchAllAgents();
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(AppRouterContext.Provider, { value: router }, createElement(AgentsPage)));
  });
  const button = (label: string) => {
    const found = root.root.findAllByType('button').find(b => b.findAll(node => node.children.includes(label)).length);
    assert.ok(found, label);
    return found;
  };
  try {
    for (const state of ['cancel', 'conflict', 'failure']) {
      outcome = state;
      await act(async () => { await button('agents.updateSkills').props.onClick(); });
      assert.ok(button('agents.updateSkills'));
      await act(async () => { button('agents.skillConfig').props.onClick(); });
      const dialog = root.root.findByType(AgentSkillDialog);
      assert.equal(dialog.props.open, true);
      assert.equal(dialog.props.agentId, 'owner');
      assert.ok(containsRestore(dialog.findByType(DialogContent).props.children));
      await act(async () => { dialog.props.onOpenChange(false); });
      await act(async () => { button('agents.newChat').props.onClick(); });
    }
    assert.equal(opened, 3);
    assert.deepEqual(chats, Array(3).fill('/chat?agent=owner'));
  } finally {
    await act(async () => { root.unmount(); });
  }
});
