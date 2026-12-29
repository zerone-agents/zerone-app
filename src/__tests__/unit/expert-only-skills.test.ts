import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { GET as getAgentSkills, POST as postAgentSkill } from '../../app/api/agents/[id]/skills/route';
import { GET as checkInstalledGet, POST as checkInstalledPost } from '../../app/api/skills/check-installed/route';
import type { AgentSkillDialog } from '../../components/agents/AgentSkillDialog';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate } from '../../i18n';
import { getDb, saveAgentConfigs, setAgentSkillEnabled, upsertCloudSkill } from '../../lib/db';
import { checkAgentsNeedingUpdates, updateAgentSkills } from '../../lib/remote-agents';
import { resolveSkillSnapshot } from '../../lib/skill-resolver';
import { skillTargetId } from '../../lib/skill-installation';
import type { RemoteAgent } from '../../types';

function writeSkill(baseDir: string, folder: string, name: string, description = 'Skill description') {
  const dir = path.join(baseDir, folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nBody\n`, 'utf-8');
  return dir;
}

test('non-expert legacy disable is ignored while DB row is preserved and expert disable still applies', async () => {
  const home = os.homedir();
  const zeroneSkills = path.join(home, '.zerone', 'skills');
  const globalSkills = path.join(home, '.agents', 'skills');
  const agentId = 'expert-only-test-agent';

  const communityDir = writeSkill(zeroneSkills, 'comm-pkg', 'comm-skill', 'Community skill');
  const expertDir = writeSkill(zeroneSkills, 'exp-pkg', 'exp-skill', 'Expert skill');
  writeSkill(globalSkills, 'local-pkg', 'local-skill', 'Local custom skill');

  upsertCloudSkill('comm-pkg', 'h-comm', 'community', skillTargetId({ dir: communityDir, source: 'cloud' }) ?? undefined);
  upsertCloudSkill('exp-pkg', 'h-exp', 'expert', skillTargetId({ dir: expertDir, source: 'cloud' }) ?? undefined);
  saveAgentConfigs([{ id: agentId, config: { defaultSkills: ['exp-pkg'] } }]);

  // Seed legacy disabled rows directly into SQLite.
  const commKey = (getDb().prepare('SELECT setting_key FROM cloud_skills WHERE skill_name = ?').get('comm-pkg') as { setting_key: string | null }).setting_key ?? 'comm-pkg';
  const expKey = (getDb().prepare('SELECT setting_key FROM cloud_skills WHERE skill_name = ?').get('exp-pkg') as { setting_key: string | null }).setting_key ?? 'exp-pkg';
  setAgentSkillEnabled(agentId, commKey, false);
  setAgentSkillEnabled(agentId, 'local-skill', false);
  setAgentSkillEnabled(agentId, expKey, false);

  const snapshot = await resolveSkillSnapshot({ agentIds: [agentId], purpose: 'settings' });
  const { skills } = await snapshot.viewFor(agentId, { enabledOnly: false });

  const comm = skills.find(s => s.name === 'comm-pkg');
  const local = skills.find(s => s.name === 'local-skill');
  const exp = skills.find(s => s.name === 'exp-pkg');

  assert.ok(comm);
  assert.equal(comm.enabled, true);
  assert.equal(comm.effective, true);
  assert.equal(comm.isExpert, undefined);

  assert.ok(local);
  assert.equal(local.enabled, true);
  assert.equal(local.effective, true);
  assert.equal(local.isExpert, undefined);

  assert.ok(exp);
  assert.equal(exp.isExpert, true);
  assert.equal(exp.enabled, false);
  assert.equal(exp.effective, false);

  // DB rows for non-expert disables remain preserved (no destructive migration).
  const commRow = getDb().prepare('SELECT enabled FROM agent_skills WHERE agent_id = ? AND skill_name = ?').get(agentId, commKey) as { enabled: number } | undefined;
  assert.equal(commRow?.enabled, 0);

  // Resetting the expert skill restores default binding (enabled = true).
  const resetRes = await postAgentSkill(
    new NextRequest(`http://localhost/api/agents/${agentId}/skills`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skillName: expKey, enabled: null, expected: false }),
    }),
    { params: Promise.resolve({ id: agentId }) },
  );
  assert.equal(resetRes.status, 200);
  const afterReset = await (await getAgentSkills(
    new NextRequest(`http://localhost/api/agents/${agentId}/skills`),
    { params: Promise.resolve({ id: agentId }) },
  )).json() as { skills: Array<{ name: string; enabled: boolean; isExpert?: boolean }> };
  assert.equal(afterReset.skills.find(s => s.name === 'exp-pkg')?.enabled, true);

  // Non-expert enable, disable, and reset all return 409 without touching DB.
  for (const enabled of [true, false, null] as const) {
    const res = await postAgentSkill(
      new NextRequest(`http://localhost/api/agents/${agentId}/skills`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skillName: commKey, enabled }),
      }),
      { params: Promise.resolve({ id: agentId }) },
    );
    assert.equal(res.status, 409);

    const localRes = await postAgentSkill(
      new NextRequest(`http://localhost/api/agents/${agentId}/skills`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skillName: 'local-skill', enabled }),
      }),
      { params: Promise.resolve({ id: agentId }) },
    );
    assert.equal(localRes.status, 409);
  }
  const commRowAfter = getDb().prepare('SELECT enabled FROM agent_skills WHERE agent_id = ? AND skill_name = ?').get(agentId, commKey) as { enabled: number } | undefined;
  assert.equal(commRowAfter?.enabled, 0);
});

test('non-expert uninstalled default skills are excluded from restorable list', async () => {
  const agentId = 'restore-filter-agent';
  upsertCloudSkill('restorable-expert', 'h1', 'expert', 'id-exp');
  upsertCloudSkill('restorable-comm', 'h2', 'community', 'id-comm');
  getDb().prepare('INSERT OR REPLACE INTO cloud_skill_uninstalls (skill_name, legacy_package, target_id) VALUES (?, 0, ?)').run('restorable-expert', 'id-exp');
  getDb().prepare('INSERT OR REPLACE INTO cloud_skill_uninstalls (skill_name, legacy_package, target_id) VALUES (?, 0, ?)').run('restorable-comm', 'id-comm');
  saveAgentConfigs([{ id: agentId, config: { defaultSkills: ['restorable-expert', 'restorable-comm'] } }]);

  const snapshot = await resolveSkillSnapshot({ agentIds: [agentId], purpose: 'settings' });
  const { restorable } = await snapshot.viewFor(agentId, { enabledOnly: false });
  assert.deepEqual(restorable, ['restorable-expert']);
});

test('check-installed supports single GET and batch POST with type metadata', async () => {
  const home = os.homedir();
  const dir = writeSkill(path.join(home, '.zerone', 'skills'), 'chk-exp', 'chk-exp-decl');
  upsertCloudSkill('chk-exp', 'h-chk', 'expert', skillTargetId({ dir, source: 'cloud' }) ?? undefined);

  const singleRes = await checkInstalledGet(new NextRequest('http://localhost/api/skills/check-installed?name=chk-exp'));
  assert.equal(singleRes.status, 200);
  const single = await singleRes.json() as { installed: boolean; type?: string | null };
  assert.equal(single.installed, true);
  assert.equal(single.type, 'expert');

  const batchRes = await checkInstalledPost(new NextRequest('http://localhost/api/skills/check-installed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ names: ['chk-exp', 'chk-missing'] }),
  }));
  assert.equal(batchRes.status, 200);
  const batch = await batchRes.json() as { skills: Array<{ name: string; installed: boolean; type?: string | null }> };
  assert.equal(batch.skills.find(s => s.name === 'chk-exp')?.installed, true);
  assert.equal(batch.skills.find(s => s.name === 'chk-exp')?.type, 'expert');
  assert.equal(batch.skills.find(s => s.name === 'chk-missing')?.installed, false);
});

test('manual update badge ignores non-expert community skills', async t => {
  const commName = 'badge-comm';
  upsertCloudSkill(commName, 'old-hash', 'community', undefined);
  const agent = { id: 'badge-agent', config: { defaultSkills: [commName] } } as RemoteAgent;

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.startsWith('/api/skills/check-installed')) {
      return Response.json({ installed: true, uninstalled: false, hash: 'old-hash', type: 'community' });
    }
    throw new Error('Unexpected fetch: ' + url);
  });

  const needs = await checkAgentsNeedingUpdates([agent]);
  assert.equal(needs['badge-agent'], false);
});

test('AgentSkillDialog renders installed experts offline and omits community/custom groups', async t => {
  const origAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  t.after(() => {
    if (origAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', origAct);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  });

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/api/agents/dlg-agent/skills')) {
      return Response.json({
        skills: [
          { settingKey: 'cloud:exp', isCloud: true, isExpert: true, name: 'offline-expert', description: 'Local desc', enabled: true, source: 'zerone' },
          { settingKey: 'cloud:comm', isCloud: true, name: 'hidden-community', description: 'Comm', enabled: true, source: 'cloud' },
          { settingKey: 'my-custom', isCloud: false, name: 'hidden-custom', description: 'Custom', enabled: true, source: 'global' },
        ],
        restorable: [],
        incomplete: false,
      });
    }
    throw new Error('offline');
  });

  const mod = await import('node:module');
  const loader = mod.default as unknown as {
    _load: (request: string, parent: NodeModule | null, isMain: boolean) => unknown;
  };
  const originalLoad = loader._load;
  const passThrough = ({ children }: { children?: unknown }) => createElement('div', null, children as never);
  loader._load = (request, parent, isMain) => {
    if (request === '@/components/ui/dialog') {
      return {
        Dialog: ({ open, children }: { open: boolean; children?: unknown }) => open ? createElement('div', null, children as never) : null,
        DialogContent: passThrough,
        DialogHeader: passThrough,
        DialogTitle: passThrough,
        DialogDescription: passThrough,
      };
    }
    if (request === '@/components/ui/tooltip') {
      return { TooltipProvider: passThrough, Tooltip: passThrough, TooltipTrigger: passThrough, TooltipContent: passThrough };
    }
    return originalLoad.call(loader, request, parent, isMain);
  };
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  delete req.cache[req.resolve('../../components/agents/AgentSkillDialog')];
  let LocalDialog: typeof AgentSkillDialog;
  try {
    ({ AgentSkillDialog: LocalDialog } = req('../../components/agents/AgentSkillDialog') as { AgentSkillDialog: typeof AgentSkillDialog });
  } finally {
    loader._load = originalLoad;
  }

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(
      I18nContext.Provider,
      { value: { locale: 'en', setLocale: () => {}, t: (key, params) => translate('en', key, params) } },
      createElement(LocalDialog, {
        open: true,
        onOpenChange: () => {},
        agentId: 'dlg-agent',
        agentName: 'Demo Agent',
      }),
    ));
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  try {
    const rendered = JSON.stringify(root.toJSON());
    assert.ok(rendered.includes('offline-expert'));
    assert.ok(!rendered.includes('hidden-community'));
    assert.ok(!rendered.includes('hidden-custom'));
    assert.ok(rendered.includes('Expert Skills'));
    assert.ok(!rendered.includes('Community Skills'));
    assert.ok(!rendered.includes('Custom Skills'));
  } finally {
    await act(async () => { root.unmount(); });
  }
});

test('AgentSkillDialog gates missing-type restorable packages on cloud expert confirmation and shows search empty copy', async t => {
  const origAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      electronAPI: {
        agents: {
          fetch: async () => ({
            ok: true,
            data: {
              success: true,
              data: [
                { name: 'legacy-comm', type: 'community', title: 'Legacy Community', description: 'Comm' },
                { name: 'legacy-exp', type: 'expert', title: 'Legacy Expert', description: 'Exp' },
                { name: 'confirmed-exp', type: 'expert', title: 'Confirmed Expert', description: 'Exp' },
              ],
            },
          }),
        },
      },
    },
  });
  t.after(() => {
    if (origAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', origAct);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/api/agents/dlg-restore/skills')) {
      return Response.json({
        skills: [],
        restorable: ['legacy-comm', 'legacy-exp', 'confirmed-exp'],
        restorableTypes: { 'legacy-comm': null, 'legacy-exp': null, 'confirmed-exp': 'expert' },
        incomplete: false,
      });
    }
    throw new Error('unexpected fetch: ' + url);
  });

  const mod = await import('node:module');
  const loader = mod.default as unknown as {
    _load: (request: string, parent: NodeModule | null, isMain: boolean) => unknown;
  };
  const originalLoad = loader._load;
  const passThrough = ({ children }: { children?: unknown }) => createElement('div', null, children as never);
  loader._load = (request, parent, isMain) => {
    if (request === '@/components/ui/dialog') {
      return {
        Dialog: ({ open, children }: { open: boolean; children?: unknown }) => open ? createElement('div', null, children as never) : null,
        DialogContent: passThrough,
        DialogHeader: passThrough,
        DialogTitle: passThrough,
        DialogDescription: passThrough,
      };
    }
    if (request === '@/components/ui/tooltip') {
      return { TooltipProvider: passThrough, Tooltip: passThrough, TooltipTrigger: passThrough, TooltipContent: passThrough };
    }
    return originalLoad.call(loader, request, parent, isMain);
  };
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  delete req.cache[req.resolve('../../components/agents/AgentSkillDialog')];
  let LocalDialog: typeof AgentSkillDialog;
  try {
    ({ AgentSkillDialog: LocalDialog } = req('../../components/agents/AgentSkillDialog') as { AgentSkillDialog: typeof AgentSkillDialog });
  } finally {
    loader._load = originalLoad;
  }

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(
      I18nContext.Provider,
      { value: { locale: 'en', setLocale: () => {}, t: (key, params) => translate('en', key, params) } },
      createElement(LocalDialog, {
        open: true,
        onOpenChange: () => {},
        agentId: 'dlg-restore',
        agentName: 'Demo Agent',
      }),
    ));
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  try {
    const rendered = JSON.stringify(root.toJSON());
    // Neither missing-type package shows a Restore button that would 400 server-side.
    assert.ok(!rendered.includes('legacy-comm'));
    assert.ok(!rendered.includes('legacy-exp'));
    assert.ok(rendered.includes('confirmed-exp'));
    assert.ok(rendered.includes('Reinstall'));

    // Searching with no matching expert shows search empty copy instead of "No skills installed".
    const input = root.root.findByType('input');
    await act(async () => {
      input.props.onChange({ target: { value: 'nonexistent-query' } });
    });
    const afterSearch = JSON.stringify(root.toJSON());
    assert.ok(afterSearch.includes('No matching expert skills'));
    assert.ok(!afterSearch.includes('No skills installed'));
  } finally {
    await act(async () => { root.unmount(); });
  }
});

test('manual update badge excludes local expert when cloud metadata reports community conflict', async t => {
  const conflictName = 'conflict-exp-comm';
  upsertCloudSkill(conflictName, 'old-hash', 'expert', undefined);
  const agent = { id: 'conflict-agent', config: { defaultSkills: [conflictName] } } as RemoteAgent;
  const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      electronAPI: {
        agents: {
          fetch: async () => ({
            ok: true,
            data: {
              success: true,
              data: { name: conflictName, type: 'community', fileHash: 'new-hash', url: 'https://example.test/pkg.zip' },
            },
          }),
        },
      },
    },
  });
  t.after(() => {
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.startsWith('/api/skills/check-installed')) {
      return Response.json({ installed: true, uninstalled: false, hash: 'old-hash', type: 'expert' });
    }
    throw new Error('Unexpected fetch: ' + url);
  });

  const needs = await checkAgentsNeedingUpdates([agent]);
  assert.equal(needs['conflict-agent'], false);
});

test('deferred backfill across missing-type reinstall and second uninstall never overwrites newer explicit disable', async () => {
  const {
    getCloudSkill,
    getUninstalledCloudSkillType,
    hasPendingSkillBackfill,
    removeCloudSkill,
    restoreCloudSkillPreferences,
    uninstallManagedSkill,
    wasCloudSkillUninstalled,
  } = await import('../../lib/db');

  const name = 'two-round-expert';
  const agentA = 'two-round-a';
  const agentB = 'two-round-b';
  const agentC = 'two-round-c';
  saveAgentConfigs([
    { id: agentA, config: { defaultSkills: [name] } },
    { id: agentB, config: {} },
    { id: agentC, config: { defaultSkills: [name] } },
  ]);

  // Round 1: legacy expert where bound A is explicitly disabled, unbound B is explicitly enabled.
  upsertCloudSkill(name, 'h1', 'expert', 'inst-1');
  const key = getCloudSkill(name)!.settingKey;
  setAgentSkillEnabled(agentA, key, false);
  setAgentSkillEnabled(agentB, key, true);
  removeCloudSkill(name, new Set([key]));
  assert.equal(getUninstalledCloudSkillType(name), 'expert');

  // Reinstall with missing type (null) inherits archived 'expert' and backfills immediately.
  upsertCloudSkill(name, 'h2', null, 'inst-2');
  getDb().prepare('UPDATE cloud_skills SET setting_key = ?, package_id = ?, active_version_id = ? WHERE skill_name = ?')
    .run(key, 'pkg-two-round', 'ver-2', name);
  restoreCloudSkillPreferences(name, undefined, []);
  assert.equal(wasCloudSkillUninstalled(name), false);
  assert.equal(hasPendingSkillBackfill(name), false);
  assert.equal(getCloudSkill(name)?.type, 'expert');
  const rowA = getDb().prepare('SELECT enabled FROM agent_skills WHERE agent_id = ? AND skill_name = ?').get(agentA, key) as { enabled: number } | undefined;
  const rowB = getDb().prepare('SELECT enabled FROM agent_skills WHERE agent_id = ? AND skill_name = ?').get(agentB, key) as { enabled: number } | undefined;
  assert.equal(rowA?.enabled, 0);
  assert.equal(rowB?.enabled, 1);

  // Unknown-type reinstall (skill_type IS NULL) stays fail-closed with pending backfill.
  const unknownName = 'unknown-type-defer';
  upsertCloudSkill(unknownName, 'hu1', null, 'inst-u1');
  const unknownKey = getCloudSkill(unknownName)!.settingKey;
  removeCloudSkill(unknownName, new Set([unknownKey]));
  assert.equal(getUninstalledCloudSkillType(unknownName), null);
  upsertCloudSkill(unknownName, 'hu2', null, 'inst-u2');
  restoreCloudSkillPreferences(unknownName, undefined, []);
  assert.equal(wasCloudSkillUninstalled(unknownName), false);
  assert.equal(hasPendingSkillBackfill(unknownName), true);

  // Round 2: B explicitly disables (1 -> 0), then managed uninstall and restore by bound agent C.
  setAgentSkillEnabled(agentB, key, false);
  assert.equal(uninstallManagedSkill(name), true);
  assert.equal(wasCloudSkillUninstalled(name), true);
  getDb().prepare("UPDATE cloud_skills SET active_version_id = 'ver-3' WHERE skill_name = ?").run(name);
  restoreCloudSkillPreferences(name, agentC, []);
  const rowBAfter = getDb().prepare('SELECT enabled, preference_locked FROM agent_skills WHERE agent_id = ? AND skill_name = ?').get(agentB, key) as { enabled: number; preference_locked: number } | undefined;
  const rowCAfter = getDb().prepare('SELECT enabled FROM agent_skills WHERE agent_id = ? AND skill_name = ?').get(agentC, key) as { enabled: number } | undefined;
  assert.equal(rowBAfter?.enabled, 0);
  assert.equal(rowBAfter?.preference_locked, 1);
  assert.equal(rowCAfter?.enabled, 1);
});

test('manual update does not report community package name when metadata lacks fileHash', async t => {
  const commName = 'comm-no-hash';
  const agent = { id: 'no-hash-agent', config: { defaultSkills: [commName] } } as RemoteAgent;
  const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      electronAPI: {
        agents: {
          fetch: async () => ({
            ok: true,
            data: { success: true, data: { name: commName, type: 'community', url: 'https://example.test/pkg.zip' } },
          }),
        },
      },
    },
  });
  t.after(() => {
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.startsWith('/api/skills/check-installed')) {
      return Response.json({ installed: true, uninstalled: false, hash: 'old-hash', type: null });
    }
    throw new Error('Unexpected fetch: ' + url);
  });

  const failures = await updateAgentSkills(agent, () => false);
  assert.deepEqual(failures, []);
});

test('pending backfill archives survive a second uninstall before expert reinstall', async () => {
  const {
    getCloudSkill,
    hasPendingSkillBackfill,
    removeCloudSkill,
    restoreCloudSkillPreferences,
    wasCloudSkillUninstalled,
  } = await import('../../lib/db');

  const name = 'pending-two-uninstalls';
  const agentA = 'pending-a';
  const agentB = 'pending-b';
  saveAgentConfigs([
    { id: agentA, config: { defaultSkills: [name] } },
    { id: agentB, config: {} },
  ]);

  // Round 1: legacy package with no recorded type; A bound disabled, B unbound explicitly enabled.
  upsertCloudSkill(name, 'h1', null, 'inst-1');
  const key = getCloudSkill(name)!.settingKey;
  setAgentSkillEnabled(agentA, key, false);
  setAgentSkillEnabled(agentB, key, true);
  removeCloudSkill(name, new Set([key]));

  // Reinstall without type -> pending_backfill = 1 (archive still unconsumed).
  upsertCloudSkill(name, 'h2', null, 'inst-2');
  getDb().prepare('UPDATE cloud_skills SET setting_key = ? WHERE skill_name = ?').run(key, name);
  restoreCloudSkillPreferences(name, undefined, []);
  assert.equal(wasCloudSkillUninstalled(name), false);
  assert.equal(hasPendingSkillBackfill(name), true);

  // Second uninstall before backfill finishes must preserve unconsumed A=0 / B=1 archive.
  removeCloudSkill(name, new Set([key]));
  assert.equal(wasCloudSkillUninstalled(name), true);

  // Reinstall explicitly as expert -> A=0 and B=1 are both restored.
  upsertCloudSkill(name, 'h3', 'expert', 'inst-3');
  getDb().prepare('UPDATE cloud_skills SET setting_key = ? WHERE skill_name = ?').run(key, name);
  restoreCloudSkillPreferences(name, undefined, []);
  assert.equal(hasPendingSkillBackfill(name), false);
  const rowA = getDb().prepare('SELECT enabled FROM agent_skills WHERE agent_id = ? AND skill_name = ?').get(agentA, key) as { enabled: number } | undefined;
  const rowB = getDb().prepare('SELECT enabled FROM agent_skills WHERE agent_id = ? AND skill_name = ?').get(agentB, key) as { enabled: number } | undefined;
  assert.equal(rowA?.enabled, 0);
  assert.equal(rowB?.enabled, 1);
});

test('missing SKILL.md scan errors are ignored while real read errors keep incomplete true', async () => {
  const { isIgnorableSkillScanError } = await import('../../lib/skill-resolver');
  const roots = new Set([path.resolve('/opt/skills')]);

  const missingSkillMd = Object.assign(new Error('ENOENT: no such file or directory, open \'/tmp/foo/SKILL.md\''), {
    code: 'ENOENT',
    path: '/tmp/foo/SKILL.md',
  });
  const missingRoot = Object.assign(new Error('ENOENT: no such file or directory, scandir \'/opt/skills\''), {
    code: 'ENOENT',
    path: '/opt/skills',
  });
  const permissionErr = Object.assign(new Error('EACCES: permission denied'), {
    code: 'EACCES',
    path: '/tmp/foo/SKILL.md',
  });
  const yamlErr = new Error('Invalid YAML frontmatter: Nested mappings are not allowed in compact mappings');
  const missingFrontmatterErr = new Error('Invalid SKILL.md format: missing frontmatter (expected --- at start)');
  const missingDescErr = new Error('SKILL.md must have a description field');
  const ioErr = Object.assign(new Error('EIO: input/output error'), { code: 'EIO', path: '/tmp/foo/SKILL.md' });

  assert.equal(isIgnorableSkillScanError(missingSkillMd, roots), true);
  assert.equal(isIgnorableSkillScanError(missingRoot, roots), true);
  assert.equal(isIgnorableSkillScanError(yamlErr, roots), true);
  assert.equal(isIgnorableSkillScanError(missingFrontmatterErr, roots), true);
  assert.equal(isIgnorableSkillScanError(missingDescErr, roots), true);
  assert.equal(isIgnorableSkillScanError(permissionErr, roots), false);
  assert.equal(isIgnorableSkillScanError(ioErr, roots), false);

  // A directory without SKILL.md or with invalid YAML frontmatter does not mark snapshot incomplete.
  const emptySkillDir = path.join(os.homedir(), '.zerone', 'skills', 'no-skill-md-dir');
  fs.mkdirSync(emptySkillDir, { recursive: true });
  fs.writeFileSync(path.join(emptySkillDir, 'README.md'), 'not a skill');
  const badYamlDir = path.join(os.homedir(), '.zerone', 'skills', 'bad-yaml-skill');
  fs.mkdirSync(badYamlDir, { recursive: true });
  fs.writeFileSync(path.join(badYamlDir, 'SKILL.md'), '---\ndescription: a: b: c\n---\nBody\n');
  const snapshot = await resolveSkillSnapshot({ agentIds: ['scan-err-agent'], purpose: 'settings' });
  assert.equal(snapshot.incomplete, false);
});
