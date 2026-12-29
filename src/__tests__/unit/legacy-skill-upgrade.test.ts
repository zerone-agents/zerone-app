import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { RestoreDefaultSkill } from '../../components/agents/RestoreDefaultSkill';
import Database from 'better-sqlite3';
import JSZip from 'jszip';
import { GET as getVersions, POST as changeVersion } from '../../app/api/skills/[name]/versions/route';
import { GET as installedList } from '../../app/api/skills/installed/route';
import { POST as installCloud } from '../../app/api/skills/install-cloud/route';
import { POST as initialize } from '../../app/api/agents/[id]/initialize-skills/route';
import { POST as batchInstalled, GET as checkInstalled } from '../../app/api/skills/check-installed/route';
import { POST as persist } from '../../app/api/agents/persist-configs/route';
import { GET as activation } from '../../app/api/agents/activation-states/route';
import { checkAgentsNeedingUpdates, fetchAllAgents, startAgentUpdater, stopAgentUpdater } from '../../lib/remote-agents';
import { NextRequest } from 'next/server';
import { createAgent } from '@zerone-agent/agent-sdk';
import { GET, DELETE } from '../../app/api/skills/[name]/route';
import { GET as settings, POST as toggle } from '../../app/api/agents/[id]/skills/route';
import { GET as list } from '../../app/api/skills/route';
import { resolveSkills, type ResolvedSkill } from '../../lib/skill-resolver';
import { resolveAgentStreamConfig } from '../../lib/agent-client/resolve-config';
import { addAgentSkill, closeDb, getAgentSkills, getCloudSkill, getDb, saveAgentConfigs, setAgentActivationState, upsertCloudSkill, setAgentSkillEnabled } from '../../lib/db';
import { FileMemoryProvider } from '../../lib/memory/file-provider';

function legacyPackage(name: string, bound = true) {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  const agentId = 'agent-' + name;
  const sdkName = name + '-expert';
  const install = (root: string, declaration: string) => {
    const dir = path.join(os.homedir(), root, 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'SKILL.md');
    fs.writeFileSync(file, `---\nname: ${declaration}\ndescription: Example\n---\nBody`, { flag: 'wx' });
    return file;
  };
  const cloudFile = install('.zerone', sdkName);
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  saveAgentConfigs([{ id: agentId, config: { defaultSkills: bound ? [name] : [] } }]);
  addAgentSkill(agentId, name, true);
  const url = 'http://localhost/api/skills/' + name;
  const params = { params: Promise.resolve({ name }) };
  const usage = async () => (await GET(new NextRequest(url), params)).json();
  const remove = (query: string) => DELETE(new NextRequest(url + '?' + query, { method: 'DELETE' }), params);
  return { agentId, sdkName, cloudFile, usage, remove, local: (decl = name) => install('.agents', decl) };
}

async function prompt(agentId: string) {
  const { agentOptions } = await resolveAgentStreamConfig({
    agentId, sessionId: agentId, prompt: 'continue', workingDirectory: process.env.ZERONE_DATA_DIR,
  }, new FileMemoryProvider(), () => {});
  const agent = createAgent({
    agent: agentOptions.agent, cwd: agentOptions.cwd, settingSources: agentOptions.settingSources, autoDiscoverSkills: agentOptions.autoDiscoverSkills,
    extraUserSkillDirs: agentOptions.extraUserSkillDirs, persistSession: false, enableFileRevert: false,
    apiKey: 'test', baseURL: 'http://127.0.0.1:1',
  });
  try {
    for await (const event of agent.query('continue')) {
      if (event.type === 'system' && event.subtype === 'init') return event.system_prompt ?? '';
    }
    assert.fail('Expected SDK init');
  } finally {
    await agent.close();
  }
}

test('a pending cloud uninstall cannot be redirected to a newly arrived local namesake', async () => {
  const name = 'confirmed';
  const pkg = legacyPackage(name);
  const before = await pkg.usage();
  const file = pkg.local();
  const stale = await pkg.remove('settingKey=' + encodeURIComponent(before.settingKey));
  assert.ok(fs.existsSync(file));
  assert.ok([404, 409].includes(stale.status));
  assert.ok(fs.existsSync(pkg.cloudFile));
  assert.ok(before.targetId);
  const result = await pkg.remove('targetId=' + encodeURIComponent(before.targetId));
  assert.equal(result.status, 200);
  assert.ok(!fs.existsSync(pkg.cloudFile));
  assert.ok(fs.existsSync(file));
  assert.equal(getAgentSkills(pkg.agentId).find(s => s.skillName === name)?.enabled, true);
});

for (const first of ['query', 'global-list']) {
  test('legacy expert opt-out survives key separation via ' + first, async () => {
    const name = 'split-' + first;
    const pkg = legacyPackage(name);
    addAgentSkill(pkg.agentId, pkg.sdkName, false);
    const other = pkg.agentId + '-other';
    addAgentSkill(other, name, true);
    addAgentSkill(other, pkg.sdkName, false);
    pkg.local();
    if (first === 'global-list') {
      const response = await list(new NextRequest('http://localhost/api/skills?scope=global'));
      assert.equal(response.status, 200);
      closeDb();
    }
    const initial = await prompt(pkg.agentId);
    assert.ok(initial.includes('<name>' + name + '</name>'));
    assert.ok(!initial.includes('<name>' + pkg.sdkName + '</name>'));
    const key = (await resolveSkills({ agentId: pkg.agentId })).find(row => row.isCloud && row.name === name)!.settingKey;
    assert.notEqual(key, name);
    assert.equal(getCloudSkill(name)!.settingKey, name);
    for (const agentId of [pkg.agentId, other]) {
      assert.equal((await resolveSkills({ agentId })).find(row => row.settingKey === key)?.enabled, false);
      assert.equal(getAgentSkills(agentId).find(s => s.skillName === pkg.sdkName)?.enabled, false);
      assert.equal(getAgentSkills(agentId).find(s => s.skillName === name)?.enabled, true);
    }
    closeDb();
    assert.ok(!(await prompt(pkg.agentId)).includes('<name>' + pkg.sdkName + '</name>'));
    setAgentSkillEnabled(pkg.agentId, key, true);
    assert.ok((await prompt(pkg.agentId)).includes('<name>' + pkg.sdkName + '</name>'));
  });
}

test('usage preview is read-only when only the directory names match', async () => {
  const name = 'preview';
  const pkg = legacyPackage(name, false);
  pkg.local('different-declaration');
  setAgentSkillEnabled(pkg.agentId, name, true);
  assert.deepEqual((await pkg.usage()).agents, [pkg.agentId]);
  assert.equal(getCloudSkill(name)?.settingKey, name);
  const before = await prompt(pkg.agentId);
  const key = getCloudSkill(name)?.settingKey;
  assert.ok(before.includes('<name>' + pkg.sdkName + '</name>'));
  const settings = getAgentSkills(pkg.agentId);
  const changes = () => getDb().prepare('SELECT total_changes()').pluck().get();
  const count = changes();
  const result = await pkg.usage();
  assert.deepEqual(result.agents, [pkg.agentId]);
  assert.equal(changes(), count);
  assert.equal(getCloudSkill(name)?.settingKey, key);
  assert.deepEqual(getAgentSkills(pkg.agentId), settings);
  const after = await prompt(pkg.agentId);
  assert.ok(after.includes('<name>different-declaration</name>'));
  assert.ok(after.includes('<name>' + pkg.sdkName + '</name>'));
});

test('confirmation expires when the cloud directory is replaced at the same path', async () => {
  const pkg = legacyPackage('replacement');
  const { targetId } = await pkg.usage();
  const dir = path.dirname(pkg.cloudFile);
  fs.renameSync(dir, dir + '.previous');
  fs.mkdirSync(dir);
  fs.writeFileSync(pkg.cloudFile, 'replacement', { flag: 'wx' });
  const result = await pkg.remove('targetId=' + encodeURIComponent(targetId));
  assert.ok([404, 409].includes(result.status));
  assert.equal(fs.readFileSync(pkg.cloudFile, 'utf8'), 'replacement');
  assert.ok(getCloudSkill('replacement'));
});

function localSkill(root: string, folder: string, name: string) {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  const dir = path.join(os.homedir(), root, 'skills', folder);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, `---\nname: ${name}\ndescription: Example\n---\nBody`, { flag: 'wx' });
  return file;
}

function routes(name: string) {
  const url = 'http://localhost/api/skills/' + name;
  const params = { params: Promise.resolve({ name }) };
  const request = (id?: string) => new NextRequest(id ? url + '?targetId=' + encodeURIComponent(id) : url);
  return {
    preview: (id?: string) => GET(request(id), params),
    remove: (id: string) => DELETE(request(id), params),
  };
}

test('a directory basename cannot select a different declaration for uninstall', async () => {
  const name = 'same-folder';
  const keep = localSkill('.agents', name, 'other-skill');
  const remove = localSkill('.zerone', name, name);
  addAgentSkill('keep', 'other-skill', false);
  const api = routes(name);
  const preview = await (await api.preview()).json();
  const res = await api.remove(preview.targetId);
  assert.equal(res.status, 200);
  assert.ok(fs.existsSync(keep));
  assert.ok(!fs.existsSync(remove));
  assert.deepEqual(getAgentSkills('keep'), [{ skillName: 'other-skill', enabled: false }]);
  assert.equal((await routes('other-skill').preview()).status, 200);
});

test('removing a local bundle preserves the disabled switch of an external copy', async () => {
  const name = 'local-bundle';
  const shared = 'local-shared';
  const keep = localSkill('.zerone', shared, shared);
  localSkill('.agents', name + '/one', name);
  localSkill('.agents', name + '/two', shared);
  addAgentSkill('exclusive', name, true);
  addAgentSkill('shared', shared, false);
  const api = routes(name);
  const preview = await (await api.preview()).json();
  assert.ok(preview.agents.includes('exclusive'));
  assert.ok(preview.agents.includes('agent-preview')); // default-on, no stored switch
  assert.equal((await api.remove(preview.targetId)).status, 200);
  assert.ok(fs.existsSync(keep));
  assert.deepEqual(getAgentSkills('exclusive'), []);
  assert.deepEqual(getAgentSkills('shared'), [{ skillName: shared, enabled: false }]);
  // Non-expert external copy stays enabled by default after #301 while DB row is preserved.
  assert.ok((await prompt('shared')).includes('<name>' + shared + '</name>'));
});

for (const enabled of [true, false]) {
  test('a post-upgrade cloud toggle stays independent of a later local copy: ' + enabled, async () => {
    const name = 'legacy-choice-' + enabled;
    const pkg = legacyPackage(name, !enabled);
    setAgentSkillEnabled(pkg.agentId, name, !enabled);
    const url = 'http://localhost/api/agents/' + pkg.agentId + '/skills';
    const params = { params: Promise.resolve({ id: pkg.agentId }) };
    const data = await (await settings(new NextRequest(url), params)).json();
    const item = data.skills.find((s: { name: string }) => s.name === name);
    const result = await toggle(new NextRequest(url, {
      method: 'POST', body: JSON.stringify({ skillName: item.settingKey, enabled }),
    }), params);
    assert.equal(result.status, 200);
    assert.equal((await prompt(pkg.agentId)).includes('<name>' + pkg.sdkName + '</name>'), enabled);
    pkg.local();
    closeDb();
    const after = await prompt(pkg.agentId);
    assert.ok(after.includes('<name>' + name + '</name>'));
    assert.equal(after.includes('<name>' + pkg.sdkName + '</name>'), enabled);
    assert.equal(getCloudSkill(name)?.settingKey, item.settingKey);
    assert.notEqual(item.settingKey, name);
  });
}

test('global listing selects an exact local copy and ambiguous names fail closed', async () => {
  const name = 'duplicate-local';
  const keep = localSkill('.agents', 'first-copy', name);
  const remove = localSkill('.zerone', 'second-copy', name);
  addAgentSkill('duplicate-owner', name, false);
  const response = await list(new NextRequest('http://localhost/api/skills?scope=global'));
  const copies = (await response.json()).skills.filter((s: { name: string }) => s.name === name);
  assert.equal(copies.length, 2);
  assert.notEqual(copies[0].targetId, copies[1].targetId);
  const api = routes(name);
  assert.equal((await api.preview()).status, 409);
  const selected = copies.find((s: { source: string }) => s.source === 'zerone');
  const preview = await (await api.preview(selected.targetId)).json();
  assert.equal(preview.directory, path.dirname(remove));
  assert.equal(preview.targetId, selected.targetId);
  assert.equal((await api.remove(preview.targetId)).status, 200);
  assert.equal((await api.remove(preview.targetId)).status, 404);
  assert.ok(fs.existsSync(keep));
  assert.ok(!fs.existsSync(remove));
  assert.deepEqual(getAgentSkills('duplicate-owner'), [{ skillName: name, enabled: false }]);
});

async function archive(name: string | string[]) {
  const zip = new JSZip();
  if (Array.isArray(name)) {
    for (const alias of name) {
      zip.file('skills/' + alias + '/SKILL.md', `---\nname: ${alias}\ndescription: Package\n---\nBody`);
    }
  } else zip.file('SKILL.md', `---\nname: ${name}\ndescription: Package\n---\nBody`);
  return zip.generateAsync({ type: 'arraybuffer' });
}

test('a missing legacy package stays pending until its declaration is restored', async t => {
  const name = 'pending-migration';
  const pkg = legacyPackage(name);
  addAgentSkill(pkg.agentId, pkg.sdkName, false);
  fs.renameSync(path.dirname(pkg.cloudFile), path.join(process.env.ZERONE_DATA_DIR!, name));
  const response = await list(new NextRequest('http://localhost/api/skills?scope=global'));
  assert.equal(response.status, 200);
  assert.equal(getCloudSkill(name)?.settingKey, name);
  const zip = await archive(pkg.sdkName);
  t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  const restore = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert' }),
  }));
  assert.equal(restore.status, 200);
  closeDb();
  assert.ok(!(await prompt(pkg.agentId)).includes('<name>' + pkg.sdkName + '</name>'));
  assert.equal((await resolveSkills({ agentId: pkg.agentId })).find(row => row.name === name)?.enabled, false);
});

test('a UUID-backed package does not own the matching legacy bare alias', async () => {
  const pkg = legacyPackage('legacy-alias');
  addAgentSkill(pkg.agentId, pkg.sdkName, false);
  localSkill('.zerone', pkg.sdkName, 'another-expert');
  upsertCloudSkill(pkg.sdkName, null, 'expert');
  const key = getCloudSkill(pkg.sdkName)!.settingKey;
  setAgentSkillEnabled(pkg.agentId, key, true);
  const result = await prompt(pkg.agentId);
  assert.ok(!result.includes('<name>' + pkg.sdkName + '</name>'));
  assert.ok(result.includes('<name>another-expert</name>'));
  assert.equal(getAgentSkills(pkg.agentId).find(row => row.skillName === key)?.enabled, true);
});

test('only confirmed UI restore reinstalls a removed default expert after hourly refresh', async t => {
  const name = 'removed-expert';
  const pkg = legacyPackage(name);
  const { agentId } = pkg;
  const other = agentId + '-other';
  saveAgentConfigs([{ id: other, config: { defaultSkills: [name] } }]);
  setAgentActivationState(other, true);
  setAgentActivationState(agentId, true);
  const initial = await prompt(agentId);
  assert.ok(initial.includes('<name>' + pkg.sdkName + '</name>'));
  const meta = { name, fileHash: 'same', url: 'https://example.test/removed.zip', type: 'expert' };
  upsertCloudSkill(name, meta.fileHash, meta.type);
  const key = (await resolveSkills({ agentId })).find(row => row.name === name)!.settingKey;
  const params = { params: Promise.resolve({ id: agentId }) };
  const off = await toggle(new NextRequest('http://localhost/api/agents/' + agentId + '/skills', {
    method: 'POST', body: JSON.stringify({ skillName: key, enabled: false }),
  }), params);
  assert.equal(off.status, 200);
  await prompt(other);
  setAgentSkillEnabled(other, key, false);
  assert.ok(!(await prompt(other)).includes('<name>' + pkg.sdkName + '</name>'));
  const preview = await pkg.usage();
  assert.equal((await pkg.remove('targetId=' + encodeURIComponent(preview.targetId))).status, 200);
  closeDb();
  const zip = await archive(pkg.sdkName);
  let downloads = 0;
  let failDownload = true;
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { electronAPI: { agents: {
    fetch: async (url: string) => ({ ok: true, data: { success: true, data: url === '/api/v1/agents'
      ? { agents: [agentId, other].map(id => ({ name: id, skills: [name] })) } : meta } }),
  } } } });
  t.after(() => {
    stopAgentUpdater();
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url === meta.url) {
      downloads++;
      return failDownload ? new Response(null, { status: 503 }) : new Response(zip);
    }
    const request = new NextRequest(new Request('http://localhost' + url, init));
    const route = request.nextUrl.pathname;
    requests.push(route);
    if (route === '/api/agents/activation-states') return activation();
    if (route === '/api/agents/persist-configs') return persist(request);
    if (route.endsWith('/initialize-skills')) return initialize(request, {
      params: Promise.resolve({ id: route.split('/')[3] }),
    });
    if (route === '/api/skills/check-installed') return checkInstalled(request);
    if (route === '/api/skills/install-cloud') return installCloud(request);
    throw new Error(route);
  });
  let refresh!: () => Promise<void>;
  const timer = t.mock.method(globalThis, 'setInterval', (fn: () => Promise<void>) => { refresh = fn; return 1; });
  startAgentUpdater();
  timer.mock.restore();
  stopAgentUpdater();
  await refresh();
  assert.ok(requests.includes('/api/skills/check-installed'));
  assert.ok(!requests.includes('/api/agents/' + agentId + '/initialize-skills'));
  assert.equal(downloads, 0);
  assert.ok(!fs.existsSync(pkg.cloudFile));
  assert.equal(getCloudSkill(name), null);
  assert.ok(!getAgentSkills(agentId).some(s => s.skillName === name || s.skillName === key));
  assert.ok(!(await prompt(agentId)).includes('<name>' + pkg.sdkName + '</name>'));
  const install = (automatic: boolean) => installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST', body: JSON.stringify({ ...meta, automatic }),
  }));
  await install(true);
  assert.equal(downloads, 0);
  const readSettings = async () => (await settings(new NextRequest('http://localhost/api/agents/' + agentId + '/skills'), params)).json();
  const { restorable } = await readSettings();
  assert.deepEqual(restorable, [name]);
  const unbound = await settings(new NextRequest('http://localhost/api/agents/unbound/skills'), {
    params: Promise.resolve({ id: 'unbound' }),
  });
  assert.deepEqual((await unbound.json()).restorable, []);
  const environment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  let root!: ReactTestRenderer;
  let refreshed = false;
  t.after(async () => {
    await act(async () => { root?.unmount(); });
    if (environment) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', environment);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  });
  await act(async () => {
    root = create(createElement(RestoreDefaultSkill, {
      name: restorable[0], agentId, onRestored: async () => {
        const data = await readSettings();
        refreshed = !data.restorable.length && data.skills.some((s: { name: string; enabled: boolean }) => s.name === name && s.enabled);
      },
    }));
  });
  const click = async (label: string) => {
    const button = root.root.findAllByType('button').find(b => b.children.includes(label));
    assert.ok(button, label);
    await act(async () => { await button.props.onClick(); });
  };
  await click('agents.skills.restore');
  await click('common.cancel');
  assert.equal(downloads, 0);
  await click('agents.skills.restore');
  await click('common.confirm');
  assert.equal(downloads, 1);
  assert.deepEqual((await readSettings()).restorable, [name]);
  assert.equal(refreshed, false);
  fs.mkdirSync(path.dirname(pkg.cloudFile));
  await click('agents.skills.restore');
  await click('common.confirm');
  assert.ok(root.root.findByProps({ role: 'alert' }).children.includes('agents.skills.restoreConflict'));
  assert.equal(downloads, 1);
  fs.rmdirSync(path.dirname(pkg.cloudFile));
  failDownload = false;
  await click('agents.skills.restore');
  await click('common.confirm');
  assert.ok(refreshed);
  assert.equal(downloads, 2);
  closeDb();
  const newKey = getCloudSkill(name)!.settingKey;
  assert.notEqual(newKey, key);
  assert.ok(!(await prompt(other)).includes('<name>' + pkg.sdkName + '</name>'));
  await refresh();
  assert.ok(!requests.includes('/api/agents/' + other + '/initialize-skills'));
  assert.equal(getAgentSkills(other).find(s => s.skillName === newKey)?.enabled, false);
  assert.ok(!(await prompt(other)).includes('<name>' + pkg.sdkName + '</name>'));
  assert.ok((await prompt(agentId)).includes('<name>' + pkg.sdkName + '</name>'));
});

test('an absent legacy expert does not classify a local namesake as an expert', async () => {
  const name = 'missing-expert';
  const pkg = legacyPackage(name, false);
  getDb().prepare('DELETE FROM agent_skills WHERE agent_id = ?').run(pkg.agentId);
  const away = path.join(process.env.ZERONE_DATA_DIR!, name);
  fs.renameSync(path.dirname(pkg.cloudFile), away);
  pkg.local();
  closeDb();
  assert.ok((await prompt(pkg.agentId)).includes('<name>' + name + '</name>'));
  const bound = pkg.agentId + '-bound';
  saveAgentConfigs([{ id: bound, config: { defaultSkills: [name] } }]);
  await prompt(bound);
  setAgentSkillEnabled(bound, name, false);
  fs.renameSync(away, path.dirname(pkg.cloudFile));
  const restored = await prompt(pkg.agentId);
  assert.ok(restored.includes('<name>' + name + '</name>'));
  assert.ok(!restored.includes('<name>' + pkg.sdkName + '</name>'));
  assert.equal(getCloudSkill(name)?.settingKey, name);
  const other = await prompt(bound);
  // Local non-expert namesake remains enabled by default after #301.
  assert.ok(other.includes('<name>' + name + '</name>'));
  assert.ok(other.includes('<name>' + pkg.sdkName + '</name>'));
});

for (const reinstall of [false, true]) {
  test('partial migration preserves disables and newer choices on ' + (reinstall ? 'reinstall' : 'update'), async t => {
    const name = reinstall ? 'multi-reinstall' : 'multi-version';
    const pkg = legacyPackage(name);
    fs.renameSync(path.dirname(pkg.cloudFile), path.join(process.env.ZERONE_DATA_DIR!, name));
    const edited = pkg.agentId + '-edited';
    saveAgentConfigs([{ id: edited, config: { defaultSkills: [name] } }]);
    for (const id of [pkg.agentId, edited]) {
      addAgentSkill(id, name, true);
      addAgentSkill(id, pkg.sdkName, false);
    }
    const installVersion = async (version: number) => {
      const zip = new JSZip();
      for (const alias of [name + '-always', ...(version === 2 ? [] : [pkg.sdkName])]) {
        zip.file('skills/' + alias + '/SKILL.md', `---\nname: ${alias}\ndescription: Test\n---\nBody`);
      }
      const data = await zip.generateAsync({ type: 'arraybuffer' });
      const download = t.mock.method(globalThis, 'fetch', async () => new Response(data));
      const response = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
        method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: String(version), restoreAgentId: reinstall && version === 3 ? edited : undefined }),
      }));
      download.mock.restore();
      assert.equal(response.status, 200);
    };
    await installVersion(1);
    await installVersion(2);
    assert.equal((await list(new NextRequest('http://localhost/api/skills?scope=global'))).status, 200);
    const key = (await resolveSkills({ agentId: edited })).find(row => row.name === name)!.settingKey;
    assert.notEqual(key, name);
    setAgentSkillEnabled(edited, key, false);
    setAgentSkillEnabled(edited, key, true);
    if (reinstall) {
      const preview = await pkg.usage();
      assert.equal((await pkg.remove('targetId=' + encodeURIComponent(preview.targetId))).status, 200);
      closeDb();
    }
    await installVersion(3);
    closeDb();
    assert.ok(!(await prompt(pkg.agentId)).includes('<name>' + pkg.sdkName + '</name>'));
    assert.equal((await resolveSkills({ agentId: pkg.agentId })).find(row => row.name === name)?.enabled, false);
    assert.ok((await prompt(edited)).includes('<name>' + pkg.sdkName + '</name>'));
  });
}

for (const when of ['before download', 'during download']) {
  test('restore preserves a local directory created ' + when, async t => {
    const name = 'occupied-' + when.split(' ')[0];
    const pkg = legacyPackage(name);
    const preview = await pkg.usage();
    assert.equal((await pkg.remove('targetId=' + encodeURIComponent(preview.targetId))).status, 200);
    const data = path.join(path.dirname(pkg.cloudFile), 'notes.txt');
    const content = '---\nname: user-local\ndescription: Local\n---\nBody';
    const occupy = () => {
      fs.mkdirSync(path.dirname(pkg.cloudFile));
      fs.writeFileSync(pkg.cloudFile, content, { flag: 'wx' });
      fs.writeFileSync(data, 'user notes', { flag: 'wx' });
    };
    const zip = await archive(pkg.sdkName);
    if (when === 'before download') occupy();
    const download = t.mock.method(globalThis, 'fetch', async () => {
      if (when === 'during download') occupy();
      return new Response(zip);
    });
    const result = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST', body: JSON.stringify({ name, restoreAgentId: pkg.agentId, url: 'https://example.test/pkg.zip', type: 'expert' }),
    }));
    assert.equal(result.status, 409);
    assert.equal(download.mock.callCount(), when === 'before download' ? 0 : 1);
    assert.equal(fs.readFileSync(data, 'utf8'), 'user notes');
    assert.equal(fs.readFileSync(pkg.cloudFile, 'utf8'), content);
    assert.equal(getCloudSkill(name), null);
    const status = await checkInstalled(new NextRequest('http://localhost/api/skills/check-installed?name=' + name));
    assert.equal((await status.json()).uninstalled, true);
  });
}

test('a missing cloud placeholder keeps its manual disable when a local namesake arrives', async () => {
  const name = 'editable-placeholder';
  const pkg = legacyPackage(name);
  const away = path.join(process.env.ZERONE_DATA_DIR!, name);
  fs.renameSync(path.dirname(pkg.cloudFile), away);
  const url = 'http://localhost/api/agents/' + pkg.agentId + '/skills';
  const params = { params: Promise.resolve({ id: pkg.agentId }) };
  await initialize(new NextRequest(url + '/initialize'), params);
  const read = async () => (await settings(new NextRequest(url), params)).json();
  const placeholder = (await read()).skills.find((s: { name: string }) => s.name === name);
  assert.equal(placeholder.source, 'cloud');
  assert.equal(placeholder.enabled, true);
  const result = await toggle(new NextRequest(url, {
    method: 'POST', body: JSON.stringify({ skillName: placeholder.settingKey, enabled: false }),
  }), params);
  assert.equal(result.status, 200);
  pkg.local();
  await read();
  fs.renameSync(away, path.dirname(pkg.cloudFile));
  closeDb();
  const text = await prompt(pkg.agentId);
  assert.ok(text.includes('<name>' + name + '</name>'));
  assert.ok(!text.includes('<name>' + pkg.sdkName + '</name>'));
  assert.equal(getCloudSkill(name)?.settingKey, placeholder.settingKey);
  assert.notEqual(placeholder.settingKey, name);
});

function requestInstall(name: string, fileHash: string, restoreAgentId?: string) {
  return installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST', body: JSON.stringify({
      name, fileHash, type: 'expert', url: 'https://example.test/pkg.zip', automatic: !restoreAgentId, restoreAgentId,
    }),
  }));
}

test('stale legacy metadata never authorizes overwriting local files', async t => {
  const name = 'stale-local';
  const pkg = legacyPackage(name);
  const dir = path.dirname(pkg.cloudFile);
  fs.renameSync(dir, path.join(process.env.ZERONE_DATA_DIR!, name));
  const local = localSkill('.zerone', name, 'personal');
  const notes = path.join(dir, 'user.txt');
  fs.writeFileSync(notes, 'notes', { flag: 'wx' });
  await prompt(pkg.agentId);
  const download = t.mock.method(globalThis, 'fetch', async () => new Response(null));
  assert.equal((await requestInstall(name, 'v2')).status, 409);
  assert.equal(download.mock.callCount(), 0);
  assert.match(fs.readFileSync(local, 'utf8'), /personal/);
  assert.equal(fs.readFileSync(notes, 'utf8'), 'notes');
});

test('an automatic update cannot replace a directory swapped during download', async t => {
  const name = 'swapped-update';
  const pkg = legacyPackage(name);
  const dir = path.dirname(pkg.cloudFile);
  const zip = await archive(pkg.sdkName);
  fs.renameSync(dir, path.join(process.env.ZERONE_DATA_DIR!, name + '-legacy'));
  const first = t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  assert.equal((await requestInstall(name, 'original')).status, 200);
  first.mock.restore();
  t.mock.method(globalThis, 'fetch', async () => {
    fs.renameSync(dir, path.join(process.env.ZERONE_DATA_DIR!, name));
    fs.mkdirSync(dir);
    fs.writeFileSync(pkg.cloudFile, 'user data', { flag: 'wx' });
    return new Response(zip);
  });
  const result = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST', body: JSON.stringify({ name, automatic: true, url: 'https://example.test/pkg.zip', fileHash: 'new' }),
  }));
  assert.equal(result.status, 409);
  assert.equal(fs.readFileSync(pkg.cloudFile, 'utf8'), 'user data');
  assert.equal(getCloudSkill(name)?.fileHash, 'original');
});

// Deferred FK violations fail COMMIT, after the filesystem switch.
function failCommit(event: 'INSERT' | 'UPDATE') {
  const db = getDb();
  db.exec(`
    CREATE TEMP TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TEMP TABLE child (id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TEMP TRIGGER reject_install AFTER ${event} ON main.cloud_skills
    BEGIN INSERT INTO child VALUES (1); END;
  `);
  return () => db.exec('DROP TRIGGER reject_install; DROP TABLE child; DROP TABLE parent;');
}

test('a failed update commit restores the previous directory and allows retry', async t => {
  const name = 'rollback-update';
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  const file = path.join(os.homedir(), '.zerone', 'skills', name, 'SKILL.md');
  let data = await archive('old-declaration');
  t.mock.method(globalThis, 'fetch', async () => new Response(data));
  assert.equal((await requestInstall(name, 'old')).status, 200);
  const original = getCloudSkill(name);
  closeDb();
  data = await archive('new-declaration');
  const reset = failCommit('UPDATE');
  assert.equal((await requestInstall(name, 'new')).status, 500);
  reset();
  assert.deepEqual(getCloudSkill(name), original);
  assert.match(fs.readFileSync(file, 'utf8'), /old-declaration/);
  assert.equal((await requestInstall(name, 'new')).status, 200);
  assert.match(fs.readFileSync(file, 'utf8'), /new-declaration/);
});

test('locked writes and failed commits never expose restored experts to disabled or unbound agents', async t => {
  const name = 'rollback-restore';
  const pkg = legacyPackage(name);
  const disabled = name + '-disabled';
  const unbound = name + '-unbound';
  saveAgentConfigs([{ id: disabled, config: { defaultSkills: [name] } }, { id: unbound, config: { defaultSkills: [] } }]);
  await prompt(disabled);
  setAgentSkillEnabled(disabled, getCloudSkill(name)!.settingKey, false);
  const preview = await pkg.usage();
  assert.equal((await pkg.remove('targetId=' + encodeURIComponent(preview.targetId))).status, 200);
  const data = await archive(pkg.sdkName);
  t.mock.method(globalThis, 'fetch', async () => new Response(data));
  const restore = () => requestInstall(name, 'new', pkg.agentId);
  const verifyHidden = async () => {
    for (const id of [disabled, unbound]) assert.ok(!(await prompt(id)).includes('<name>' + pkg.sdkName + '</name>'));
  };
  for (const failure of ['lock', 'commit']) {
    const db = getDb();
    const other = new Database(db.name);
    db.pragma('busy_timeout = 20');
    if (failure === 'lock') other.exec('BEGIN IMMEDIATE');
    else failCommit('INSERT');
    try {
      assert.equal((await restore()).status, 500);
    } finally {
      other.close();
      closeDb();
    }
    assert.ok(!fs.existsSync(path.dirname(pkg.cloudFile)));
    assert.equal(getCloudSkill(name), null);
    await verifyHidden();
  }
  assert.equal((await restore()).status, 200);
  await verifyHidden();
  assert.ok((await prompt(pkg.agentId)).includes('<name>' + pkg.sdkName + '</name>'));
});

test('a replacement directory uses local preferences across Query, listing and uninstall', async t => {
  const name = 'directory-reuse';
  const localName = 'personal-disabled';
  const agentId = 'reuse-owner';
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  const other = localSkill('.agents', 'original-copy', localName);
  saveAgentConfigs([{ id: agentId, config: { defaultSkills: [name] } }]);
  await prompt(agentId);
  setAgentSkillEnabled(agentId, localName, false);
  const zip = await archive('cloud-original');
  t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  assert.equal((await requestInstall(name, 'v1')).status, 200);
  const initial = await prompt(agentId);
  assert.ok(initial.includes('<name>cloud-original</name>'));
  // Local non-expert copy remains enabled by default after #301.
  assert.ok(initial.includes('<name>' + localName + '</name>'));
  const original = await (await routes(name).preview()).json();
  const cloud = getCloudSkill(name)!;
  fs.renameSync(original.directory, path.join(process.env.ZERONE_DATA_DIR!, name));
  const file = localSkill('.zerone', name, localName);
  closeDb();
  // Local non-expert copy remains enabled by default after #301.
  assert.ok((await prompt(agentId)).includes('<name>' + localName + '</name>'));
  assert.equal((await requestInstall(name, 'v2')).status, 409);
  const global = await list(new NextRequest('http://localhost/api/skills?scope=global'));
  const item = (await global.json()).skills.find((s: { filePath: string }) => s.filePath === file);
  assert.equal(item.name, localName);
  assert.equal(item.settingKey, localName);
  assert.equal(item.isCloud, false);
  assert.equal((await routes(name).preview()).status, 404);
  assert.equal((await routes(name).remove(original.targetId)).status, 404);
  assert.ok(fs.existsSync(file));
  const preview = await (await routes(localName).preview(item.targetId)).json();
  assert.equal(preview.directory, original.directory);
  assert.equal((await routes(localName).remove(item.targetId)).status, 200);
  assert.ok(fs.existsSync(other));
  assert.equal(getAgentSkills(agentId).find(row => row.skillName === localName)?.enabled, false);
  assert.ok(!getAgentSkills(agentId).some(row => row.skillName === cloud.settingKey));
  assert.deepEqual(getCloudSkill(name), cloud);
});

test('switching expert versions preserves disabled and unbound Agent restrictions and rolls back on failure', async t => {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  const name = 'versioned-expert';
  const disabled = 'version-disabled';
  const unbound = 'version-unbound';
  const bound = 'version-bound';
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type, setting_key) VALUES (?, 'expert', ?)")
    .run(name, `cloud:${name}`);
  saveAgentConfigs([disabled, unbound, bound].map(id => ({ id, config: { defaultSkills: id === unbound ? [] : [name] } })));
  const data = await archive(name);
  t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/version.json')
    ? Response.json(['v2', 'v3'].map(version => ({ version, file_name: version + '.zip' }))) : new Response(data));
  assert.equal((await requestInstall(name, 'v1')).status, 200);
  const original = getCloudSkill(name)!;
  await prompt(disabled);
  setAgentSkillEnabled(disabled, original.settingKey, false);
  const checkAccess = async () => {
    for (const id of [disabled, unbound, bound]) {
      assert.equal((await prompt(id)).includes('<name>' + name + '</name>'), id === bound, id);
      assert.ok(!getAgentSkills(id).some(item => item.skillName === name));
    }
  };
  const change = (version: string) => changeVersion(new NextRequest('http://localhost/api/skills/' + name + '/versions', {
    method: 'POST', body: JSON.stringify({ version }),
  }), { params: Promise.resolve({ name }) });
  await checkAccess();
  assert.equal((await change('v2')).status, 200);
  closeDb();
  await checkAccess();
  const current = getCloudSkill(name)!;
  assert.equal(current.settingKey, original.settingKey);
  assert.notEqual(current.installationId, original.installationId);
  assert.notEqual(current.fileHash, 'v1');
  const dir = path.join(os.homedir(), '.zerone', 'skills', name);
  const reset = failCommit('UPDATE');
  assert.equal((await change('v3')).status, 500);
  reset();
  assert.deepEqual(getCloudSkill(name), current);
  assert.equal(fs.readFileSync(path.join(dir, '.version'), 'utf8'), 'v2');
  await checkAccess();
  fs.renameSync(dir, path.join(process.env.ZERONE_DATA_DIR!, name));
  const file = localSkill('.zerone', name, 'version-replacement');
  assert.equal((await change('v3')).status, 409);
  assert.match(fs.readFileSync(file, 'utf8'), /version-replacement/);
});

test('SDK discovery controls installed status, same-hash repair and staged package validation', async t => {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  const name = 'nested-repair';
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  const zip = new JSZip();
  zip.file('group/deep/SKILL.md', '---\nname: nested-working\ndescription: Nested\n---\nBody');
  let data = await zip.generateAsync({ type: 'arraybuffer' });
  let downloads = 0;
  t.mock.method(globalThis, 'fetch', async () => { downloads++; return new Response(data); });
  const status = async (expected: boolean) => {
    const result = await checkInstalled(new NextRequest('http://localhost/api/skills/check-installed?name=' + name));
    const state = await result.json();
    assert.equal(state.installed, expected);
    assert.equal(state.hash, expected ? 'v2' : null);
    const list = await (await installedList()).json();
    assert.equal(list.skills.some((item: { name: string }) => item.name === name), expected);
  };
  assert.equal((await requestInstall(name, 'v2')).status, 200);
  await status(true);
  const file = path.join(os.homedir(), '.zerone', 'skills', name, 'group/deep/SKILL.md');
  assert.equal((await (await requestInstall(name, 'v2')).json()).skipped, true);
  assert.equal(downloads, 1);
  fs.renameSync(file, path.join(process.env.ZERONE_DATA_DIR!, name));
  await status(false);
  assert.equal((await requestInstall(name, 'v2')).status, 200);
  assert.equal(downloads, 2);
  await status(true);
  const current = getCloudSkill(name);
  for (const entry of ['README.md', 'SKILL.md']) {
    const bad = new JSZip();
    bad.file(entry, 'No frontmatter');
    data = await bad.generateAsync({ type: 'arraybuffer' });
    assert.equal((await requestInstall(name, 'v3')).status, 422);
    assert.deepEqual(getCloudSkill(name), current);
    assert.match(fs.readFileSync(file, 'utf8'), /nested-working/);
  }
});

test('background repair preserves drafts and rechecks changes during download and confirmation', async t => {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  const name = 'repair-drafts';
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  const dir = path.join(os.homedir(), '.zerone', 'skills', name);
  const file = path.join(dir, 'SKILL.md');
  const note = path.join(dir, 'notes.txt');
  const data = await archive(name);
  let edit = false;
  t.mock.method(globalThis, 'fetch', async () => {
    if (edit) fs.writeFileSync(note, 'during download');
    return new Response(data);
  });
  const repair = (legacyTargetId?: string) => installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST', body: JSON.stringify({ name, fileHash: 'v2', url: 'https://example.test/pkg.zip', legacyTargetId }),
  }));
  assert.equal((await requestInstall(name, 'v2')).status, 200);
  fs.renameSync(file, file + '.bak');
  fs.writeFileSync(note, 'draft');
  assert.equal((await requestInstall(name, 'v2')).status, 409);
  assert.equal(fs.readFileSync(note, 'utf8'), 'draft');
  const { legacyTargetId } = await (await repair()).json();
  assert.ok(legacyTargetId);
  fs.writeFileSync(file, 'unfinished');
  assert.equal((await repair(legacyTargetId)).status, 409);
  assert.equal((await requestInstall(name, 'v2')).status, 409);
  const result = await repair((await (await repair()).json()).legacyTargetId);
  assert.equal(result.status, 200);
  const { backup } = await result.json();
  assert.equal(fs.readFileSync(path.join(backup, 'notes.txt'), 'utf8'), 'draft');
  assert.ok(fs.existsSync(path.join(backup, 'SKILL.md.bak')));
  fs.renameSync(file, path.join(backup, 'fresh'));
  edit = true;
  assert.equal((await requestInstall(name, 'v2')).status, 409);
  assert.equal(fs.readFileSync(note, 'utf8'), 'during download');
});

test('relative links survive staging cleanup and broken links cannot replace the package', {
  skip: process.platform === 'win32',
}, async t => {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  const name = 'linked-expert';
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  saveAgentConfigs([{ id: name, config: { defaultSkills: [name] } }]);
  const zip = new JSZip();
  const prefix = 'group/nested/';
  zip.file(prefix + 'declaration.md', '---\nname: linked-declaration\ndescription: Example\n---\nBody');
  zip.file(prefix + 'SKILL.md', 'declaration.md', { unixPermissions: 0o120777 });
  t.mock.method(globalThis, 'fetch', async () => new Response(await zip.generateAsync({ type: 'arraybuffer', platform: 'UNIX' })));
  assert.equal((await requestInstall(name, 'first')).status, 200);
  const file = path.join(os.homedir(), '.zerone', 'skills', name, prefix, 'SKILL.md');
  assert.equal(fs.readlinkSync(file), 'declaration.md');
  assert.match(await prompt(name), /<name>linked-declaration<\/name>/);
  zip.file('outside', '../missing', { unixPermissions: 0o120777 });
  assert.equal((await requestInstall(name, 'second')).status, 422);
  assert.match(fs.readFileSync(file, 'utf8'), /linked-declaration/);
});

test('marker-only experts require confirmation, then hashless updates use the manifest once per version', async t => {
  const name = 'marker-only';
  const file = localSkill('.zerone', name, name);
  const marker = path.join(path.dirname(file), '.version');
  fs.writeFileSync(marker, 'v1');
  const id = 'marker-unbound';
  const disabled = 'marker-disabled';
  const bound = 'marker-bound';
  saveAgentConfigs([disabled, bound].map(id => ({ id, config: { defaultSkills: [name] } })));
  addAgentSkill(disabled, name, false);
  saveAgentConfigs([{ id, config: { defaultSkills: [] } }]);
  assert.equal(getCloudSkill(name), null);
  assert.equal((await initialize(new NextRequest('http://localhost'), { params: Promise.resolve({ id }) })).status, 200);
  assert.equal(getCloudSkill(name), null);
  assert.ok(!(await prompt(id)).includes('<name>' + name + '</name>'));

  const zip = await archive(name);
  const params = { params: Promise.resolve({ name }) };
  const endpoint = '/api/skills/' + name + '/versions';
  const versions = ['v2', 'v1'];
  let downloads = 0;
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const names = [name, ...Array.from({ length: 19 }, (_, i) => 'batch-' + i)];
  const agents = Array.from({ length: 5 }, (_, i) => ({ name: 'batch-agent-' + i, skills: names }));
  for (const skill of names.slice(1)) {
    localSkill('.zerone', skill, skill);
    upsertCloudSkill(skill, 'hash', 'expert');
  }
  for (let i = 0; i < 80; i++) localSkill('.agents', 'regular-' + i, 'regular-' + i);
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { electronAPI: { agents: {
    fetch: async (url: string) => ({ ok: true, data: { success: true, data: url === '/api/v1/agents'
      ? { agents } : { name: url.split('/').pop(), fileHash: 'hash' } } }),
  } } } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  let scans = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('/version.json')) return Response.json(versions.map(version => ({ version, file_name: version + '.zip' })));
    if (url.endsWith('.zip')) { downloads++; return new Response(zip); }
    const request = new NextRequest(new Request('http://localhost' + url, init));
    if (url === endpoint) return init?.method === 'POST' ? changeVersion(request, params) : getVersions(request, params);
    if (url === '/api/skills/check-installed') { scans++; return batchInstalled(request); }
    if (url === '/api/agents/activation-states') return Response.json({ states: Object.fromEntries(agents.map(a => [a.name, true])) });
    if (url === '/api/agents/persist-configs' || url.endsWith('/initialize-skills')) return Response.json({ success: true });
    throw new Error(url);
  });
  const change = (legacyTargetId?: string) => changeVersion(new NextRequest('http://localhost' + endpoint, {
    method: 'POST', body: JSON.stringify({ version: 'v2', legacyTargetId }),
  }), params);
  assert.equal((await requestInstall(name, 'hash')).status, 409);
  const challenge = await change();
  assert.equal(challenge.status, 409);
  const { legacyTargetId } = await challenge.json();
  assert.ok(legacyTargetId);
  const switched = await change(legacyTargetId);
  assert.equal(switched.status, 200);
  closeDb();
  assert.equal((await resolveSkills({ agentId: disabled })).find(row => row.isCloud && row.name === name)?.enabled, false);
  assert.ok(!(await prompt(disabled)).includes('<name>' + name + '</name>'));
  assert.ok((await prompt(bound)).includes('<name>' + name + '</name>'));
  assert.equal(fs.readFileSync(path.join((await switched.json()).backup, '.version'), 'utf8'), 'v1');
  assert.ok(!(await prompt(id)).includes('<name>' + name + '</name>'));
  const remote = await fetchAllAgents();
  assert.equal(remote?.length, 5);
  const check = async (pending: boolean) => {
    const before = scans;
    assert.deepEqual(Object.values(await checkAgentsNeedingUpdates(remote!)), agents.map(() => pending));
    assert.equal(scans, before + 1);
  };
  let refresh!: () => Promise<void>;
  const timer = t.mock.method(globalThis, 'setInterval', (fn: () => Promise<void>) => { refresh = fn; return 1; });
  startAgentUpdater();
  timer.mock.restore();
  stopAgentUpdater();
  await check(false);
  await refresh();
  assert.equal(scans, 2);
  assert.equal(downloads, 1);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'v2');
  versions.unshift('v3');
  await check(true);
  await refresh();
  await refresh();
  assert.equal(downloads, 2);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'v3');
  await check(false);
  fs.renameSync(file, file + '.bak');
  await check(true);
});

test('an unreadable published command stays reserved until explicit uninstall', async t => {
  const pkg = 'reserved-package';
  const name = 'reserved-command';
  const agentId = 'reserved-owner';
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(pkg);
  const local = localSkill('.agents', name, name);
  const zip = await archive(name);
  t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  saveAgentConfigs([{ id: agentId, config: { defaultSkills: [pkg] } }]);
  assert.equal((await requestInstall(pkg, 'v1')).status, 200);
  const file = path.join(os.homedir(), '.zerone', 'skills', pkg, 'SKILL.md');
  const active = () => resolveSkills({ agentId, view: 'invocation' }).then(rows => rows.find(row => row.name === name));
  assert.equal((await active())?.isCloud, true);
  fs.renameSync(file, file + '.draft');
  closeDb();
  assert.equal(await active(), undefined);
  assert.ok(!(await prompt(agentId)).includes('<name>' + name + '</name>'));
  fs.renameSync(file + '.draft', file);
  const api = routes(pkg);
  const preview = await (await api.preview()).json();
  assert.equal((await api.remove(preview.targetId)).status, 200);
  assert.ok(fs.existsSync(local));
  assert.equal((await active())?.isCloud, false);
});

for (const action of ['enable', 'reset', 'uninstall'] as const) {
  test('local ' + action + ' preserves a shared legacy expert disable across restart', async () => {
    const name = 'bare-' + action;
    const pkg = legacyPackage(name);
    const file = pkg.local();
    const other = name + '-unbound';
    saveAgentConfigs([{ id: other, config: {} }]);
    getDb().prepare('UPDATE agent_skills SET enabled = 0 WHERE agent_id = ? AND skill_name = ?').run(pkg.agentId, name);
    assert.ok(!(await prompt(pkg.agentId)).includes('<name>' + pkg.sdkName + '</name>'));
    const change = (id: string, enabled: boolean | null) => toggle(new NextRequest('http://localhost', {
      method: 'POST', body: JSON.stringify({ skillName: name, enabled }),
    }), { params: Promise.resolve({ id }) });
    if (action === 'uninstall') {
      const target = (await resolveSkills({ includeContent: true })).find(s => s.filePath === file)!.targetId!;
      assert.equal((await routes(name).remove(target)).status, 200);
      closeDb();
      assert.notEqual(getCloudSkill(name)?.settingKey, name);
      for (const id of [pkg.agentId, other]) {
        assert.ok(!(await prompt(id)).includes('<name>' + pkg.sdkName + '</name>'));
      }
    } else {
      assert.equal((await change(pkg.agentId, action === 'enable' ? true : null)).status, 409);
      assert.equal((await change(other, true)).status, 409);
      fs.renameSync(file, file + '.away');
      closeDb();
      assert.ok(!(await prompt(pkg.agentId)).includes('<name>' + pkg.sdkName + '</name>'));
    }
  });
}

test('a shadowed copy never cancels a legacy declaration opt-out', async () => {
  const name = 'legacy-shadow';
  const pkg = legacyPackage(name);
  addAgentSkill(pkg.agentId, pkg.sdkName, false);
  const original = getAgentSkills(pkg.agentId);
  const check = async () => {
    assert.ok(!(await prompt(pkg.agentId)).includes('<name>' + pkg.sdkName + '</name>'));
    assert.deepEqual(getAgentSkills(pkg.agentId), original);
    assert.equal(getCloudSkill(name)?.settingKey, name);
  };
  await check();
  const local = pkg.local(pkg.sdkName);
  await check();
  fs.renameSync(local, local + '.away');
  await check();
});

test('unconfirmed marker-only settings reject edits instead of losing a saved preference', async () => {
  const name = 'pending-toggle';
  const file = localSkill('.zerone', name, name);
  fs.writeFileSync(path.join(path.dirname(file), '.version'), 'v1');
  const id = 'pending-owner';
  saveAgentConfigs([{ id, config: { defaultSkills: [name] } }]);
  const item = (await resolveSkills({ agentId: id })).find(s => s.name === name)!;
  assert.equal(item.reason, 'unconfirmed');
  for (const skillName of [item.settingKey, name]) {
    const res = await toggle(new NextRequest('http://localhost', {
      method: 'POST', body: JSON.stringify({ skillName, enabled: false }),
    }), { params: Promise.resolve({ id }) });
    assert.equal(res.status, 409);
  }
  assert.deepEqual(getAgentSkills(id), []);
});

for (const firstEnable of [false, true]) {
  test('reset follows expert binding without clearing shared opt-outs, firstEnable=' + firstEnable, async () => {
    const name = 'shared-reset-' + firstEnable;
    const pkg = legacyPackage(name);
    pkg.local(pkg.sdkName);
    const other = name + '-other';
    saveAgentConfigs([{ id: other, config: { defaultSkills: [name] } }]);
    for (const id of [pkg.agentId, other]) addAgentSkill(id, pkg.sdkName, false);
    const rows = (agentId = pkg.agentId) => resolveSkills({ agentId });
    const cloud = async (id?: string) => (await rows(id)).find(row => row.isCloud && row.name === name)!;
    const key = (await cloud()).settingKey;
    const update = (enabled: boolean | null, expected: boolean, skillName = key) =>
      toggle(new NextRequest('http://localhost', { method: 'POST', body: JSON.stringify({ skillName, enabled, expected }) }),
        { params: Promise.resolve({ id: pkg.agentId }) });
    assert.equal((await cloud()).preference, false);
    if (firstEnable) assert.equal((await update(true, false)).status, 200);
    assert.equal((await update(null, firstEnable)).status, 200);
    closeDb();
    assert.equal((await cloud()).preference, undefined);
    assert.equal((await cloud()).enabled, true);
    // Local non-expert copy remains enabled by default after #301.
    assert.equal((await rows()).find(row => !row.isCloud && row.name === pkg.sdkName)?.enabled, true);
    assert.equal((await cloud(other)).enabled, false);
    saveAgentConfigs([{ id: pkg.agentId, config: { defaultSkills: [] } }]);
    assert.equal((await cloud()).enabled, false);
    // Toggling non-expert local copy is rejected with 409 after #301.
    assert.equal((await update(true, false, pkg.sdkName)).status, 409);
    assert.equal((await cloud()).preference, undefined);
    assert.equal((await cloud(other)).enabled, false);
  });
}

for (const [action, declaration] of [
  ['untouched', 'present'], ['enable', 'present'], ['reset', 'present'], ['replace', 'present'],
  ['uninstall', 'missing'], ['reset', 'missing'], ['enable', 'broken'], ['replace', 'missing'],
]) {
  test('marker-only opt-out survives local ' + action + ' with declaration ' + declaration + ' only for the same installation', async t => {
    const name = 'marker-local-' + action + '-' + declaration;
    const agentId = 'owner-' + name;
    const dir = path.dirname(localSkill('.zerone', name, name));
    fs.writeFileSync(path.join(dir, '.version'), 'v1');
    saveAgentConfigs([{ id: agentId, config: { defaultSkills: [name] } }]);
    addAgentSkill(agentId, name, false);
    const local = localSkill('.agents', name, name);
    const file = path.join(dir, 'SKILL.md');
    const original = fs.readFileSync(file);
    if (declaration === 'missing') fs.renameSync(file, file + '.away');
    if (declaration === 'broken') fs.writeFileSync(file, '---\nname: [\n---\n');
    if (action === 'uninstall') {
      const target = (await resolveSkills({ includeContent: true })).find(s => s.filePath === local)!.targetId!;
      assert.ok(target);
      const api = routes(name);
      assert.equal((await api.preview(target)).status, 200);
      assert.equal((await api.remove(target)).status, 200);
      assert.equal(fs.existsSync(local), false);
    } else if (action !== 'untouched') {
      const response = await toggle(new NextRequest('http://localhost', {
        method: 'POST', body: JSON.stringify({ skillName: name, enabled: action === 'reset' ? null : true, expected: false }),
      }), { params: Promise.resolve({ id: agentId }) });
      // Non-expert marker-only local copies cannot be toggled after #301.
      assert.equal(response.status, 409);
    }
    if (declaration === 'missing') fs.renameSync(file + '.away', file);
    if (declaration === 'broken') fs.writeFileSync(file, original);
    closeDb();
    assert.equal(getCloudSkill(name), null);
    if (action === 'replace') {
      fs.renameSync(dir, path.join(process.env.ZERONE_DATA_DIR!, name));
      localSkill('.zerone', name, name);
      fs.writeFileSync(path.join(dir, '.version'), 'v1');
    }
    const zip = await archive(name);
    t.mock.method(globalThis, 'fetch', async () => new Response(zip));
    const install = (legacyTargetId?: string) => installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v2', legacyTargetId }),
    }));
    const challenge = await install();
    assert.equal(challenge.status, 409);
    const { legacyTargetId } = await challenge.json();
    assert.ok(legacyTargetId);
    assert.equal((await install(legacyTargetId)).status, 200);
    closeDb();
    const rows = await resolveSkills({ agentId });
    assert.equal(rows.find(row => row.isCloud && row.name === name)?.enabled, false);
    assert.equal(rows.find(row => !row.isCloud && row.name === name)?.enabled, action === 'uninstall' ? undefined : true);
    assert.equal((await prompt(agentId)).includes('<name>' + name + '</name>'), false);
  });
}

async function confirmLegacyUpgrade(t: TestContext, name: string, published: string | string[]) {
  const zip = await archive(published);
  t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  const install = (legacyTargetId?: string) => installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v2', legacyTargetId }),
  }));
  const challenge = await install();
  assert.equal(challenge.status, 409);
  const { legacyTargetId } = await challenge.json();
  assert.ok(legacyTargetId);
  assert.equal((await install(legacyTargetId)).status, 200);
  closeDb();
}

function bindLegacyAgents(name: string, declaration: string, first = 'A-' + name) {
  const agents = [first, 'B-' + name, 'C-' + name];
  saveAgentConfigs(agents.map(id => ({ id, config: { defaultSkills: [name] } })));
  for (const id of agents.slice(0, 2)) addAgentSkill(id, declaration, false);
  return agents;
}

async function checkLegacyAgents(agents: string[], name: string, published: string[]) {
  for (const [index, agentId] of agents.entries()) {
    const row = (await resolveSkills({ agentId })).find(item => item.isCloud && item.name === name);
    assert.equal(row?.enabled, index === 2, agentId);
    const init = await prompt(agentId);
    for (const alias of published) assert.equal(init.includes('<name>' + alias + '</name>'), index === 2, alias);
  }
}

for (const renamed of [false, true]) {
  test('registered legacy cloud upgrade, renamed=' + renamed, async t => {
    const name = 'registered-upgrade-' + renamed;
    const pkg = legacyPackage(name);
    const agents = bindLegacyAgents(name, pkg.sdkName, pkg.agentId);
    const published = renamed ? name + '-new' : pkg.sdkName;
    await checkLegacyAgents(agents, name, [pkg.sdkName]);
    await confirmLegacyUpgrade(t, name, published);
    await checkLegacyAgents(agents, name, [published]);
    for (const id of agents.slice(0, 2)) {
      assert.ok(getAgentSkills(id).some(row => row.skillName === pkg.sdkName && !row.enabled));
    }
  });
}

test('registered legacy rename respects resets, explicit grants and local-only disables', async t => {
  const name = 'registered-choice';
  const pkg = legacyPackage(name);
  pkg.local(pkg.sdkName);
  const [reset, granted, local] = bindLegacyAgents(name, pkg.sdkName, pkg.agentId);
  setAgentSkillEnabled(local, pkg.sdkName, false);
  const cloud = async (agentId: string) =>
    (await resolveSkills({ agentId })).find(row => row.isCloud && row.name === name)!;
  const key = (await cloud(reset)).settingKey;
  for (const [id, enabled] of [[reset, null], [granted, true]] as const) {
    const response = await toggle(new NextRequest('http://localhost', {
      method: 'POST', body: JSON.stringify({ skillName: key, enabled, expected: false }),
    }), { params: Promise.resolve({ id }) });
    assert.equal(response.status, 200);
  }
  await confirmLegacyUpgrade(t, name, name + '-new');
  for (const id of [reset, granted, local]) {
    assert.equal((await cloud(id)).enabled, true, id);
    assert.ok(getAgentSkills(id).some(row => row.skillName === pkg.sdkName && !row.enabled));
  }
  assert.equal((await cloud(reset)).preference ?? null, null);
  assert.equal((await cloud(granted)).preference, true);
});

for (const source of ['registered', 'marker']) {
  for (const broken of [false, true]) {
    for (const action of ['none', 'uninstall', 'reset', 'enable']) {
      const name = ['legacy-matrix', source, broken, action].join('-');
      test(name, async t => {
        const first = name + '-first';
        const second = name + '-second';
        const file = localSkill('.zerone', name + '/one', first);
        localSkill('.zerone', name + '/two', second);
        if (source === 'registered') {
          getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
        } else {
          fs.writeFileSync(path.join(path.dirname(file), '..', '.version'), 'v1');
        }
        const agents = bindLegacyAgents(name, first);
        if (broken) fs.writeFileSync(file, '---\nname: ' + first + '\n---\nBody');
        if (action !== 'none') {
          const copy = localSkill('.agents', first, first);
          if (action === 'uninstall') {
            const rows = await resolveSkills({ includeContent: true });
            const target = rows.find(row => row.filePath === copy)?.targetId;
            assert.ok(target);
            assert.equal((await routes(first).remove(target)).status, 200);
          } else {
            const body = { skillName: first, enabled: action === 'enable' ? true : null, expected: false };
            const result = await toggle(new NextRequest('http://localhost', {
              method: 'POST', body: JSON.stringify(body),
            }), { params: Promise.resolve({ id: agents[0] }) });
            assert.equal(result.status, 409);
          }
        }
        await confirmLegacyUpgrade(t, name, [first, second]);
        await checkLegacyAgents(agents, name, [first, second]);
      });
    }
  }
}

test('pending registered opt-outs respect subsequent cloud resets and explicit grants', async t => {
  const name = 'pending-registered-choices';
  const pkg = legacyPackage(name);
  const [reset, grant] = bindLegacyAgents(name, pkg.sdkName, pkg.agentId);
  const copy = pkg.local(pkg.sdkName);
  fs.writeFileSync(pkg.cloudFile, `---\nname: ${pkg.sdkName}\n---\nBody`);
  const rows = await resolveSkills({ includeContent: true });
  const target = rows.find(row => row.filePath === copy)?.targetId;
  const key = rows.find(row => row.isCloud && row.name === name)?.settingKey;
  assert.ok(target && key);
  assert.equal((await routes(pkg.sdkName).remove(target)).status, 200);
  const pending = () => getDb().prepare('SELECT agent_id FROM pending_skill_disables WHERE skill_name = ?')
    .all(pkg.sdkName) as { agent_id: string }[];
  assert.deepEqual(new Set(pending().map(row => row.agent_id)), new Set([reset, grant]));
  for (const [id, enabled] of [[reset, null], [grant, true]] as const) {
    const result = await toggle(new NextRequest('http://localhost', {
      method: 'POST', body: JSON.stringify({ skillName: key, enabled }),
    }), { params: Promise.resolve({ id }) });
    assert.equal(result.status, 200);
  }
  await confirmLegacyUpgrade(t, name, pkg.sdkName);
  for (const agentId of [reset, grant]) {
    const row: ResolvedSkill | undefined = (await resolveSkills({ agentId })).find(item => item.settingKey === key);
    assert.equal(row?.enabled, true);
    assert.equal(row.preference, agentId === reset ? undefined : true);
  }
});

for (const action of ['none', 'uninstall', 'reset', 'enable'] as const) {
  test('in-place repair preserves registered legacy opt-outs after local ' + action, async () => {
    const name = 'legacy-inplace-repair-' + action;
    const first = name + '-first';
    const second = name + '-second';
    const file = localSkill('.zerone', name + '/one', first);
    const original = fs.readFileSync(file);
    localSkill('.zerone', name + '/two', second);
    getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
    const agents = bindLegacyAgents(name, first);
    fs.writeFileSync(file, '---\nname: ' + first + '\n---\nBody');
    if (action !== 'none') {
      const copy = localSkill('.agents', first, first);
      if (action === 'uninstall') {
        const rows = await resolveSkills({ includeContent: true });
        const target = rows.find(row => row.filePath === copy)?.targetId;
        assert.ok(target);
        assert.equal((await routes(first).remove(target)).status, 200);
      } else {
        const body = { skillName: first, enabled: action === 'enable' ? true : null, expected: false };
        const result = await toggle(new NextRequest('http://localhost', {
          method: 'POST', body: JSON.stringify(body),
        }), { params: Promise.resolve({ id: agents[0] }) });
        assert.equal(result.status, 409);
      }
    }
    fs.writeFileSync(file, original);
    closeDb();
    await checkLegacyAgents(agents, name, [first, second]);
    if (action === 'reset' || action === 'enable') {
      const aLocal = (await resolveSkills({ agentId: agents[0] })).find(item => !item.isCloud && item.name === first);
      const bLocal = (await resolveSkills({ agentId: agents[1] })).find(item => !item.isCloud && item.name === first);
      assert.equal(aLocal?.enabled, true);
      assert.equal(bLocal?.enabled, true);
    }
  });
}

for (const timing of ['before-repair', 'after-repair'] as const) {
  test('in-place repair respects cloud reset and explicit grant ' + timing, async () => {
    const name = 'legacy-inplace-choice-' + timing;
    const first = name + '-first';
    const second = name + '-second';
    const file = localSkill('.zerone', name + '/one', first);
    const original = fs.readFileSync(file);
    localSkill('.zerone', name + '/two', second);
    getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
    const [reset, grant, kept, control] = ['reset', 'grant', 'kept', 'control'].map(role => role + '-' + name);
    saveAgentConfigs([reset, grant, kept, control].map(id => ({ id, config: { defaultSkills: [name] } })));
    for (const id of [reset, grant, kept]) addAgentSkill(id, first, false);
    fs.writeFileSync(file, '---\nname: ' + first + '\n---\nBody');
    const copy = localSkill('.agents', first, first);
    const rows = await resolveSkills({ includeContent: true });
    const target = rows.find(row => row.filePath === copy)?.targetId;
    const key = rows.find(row => row.isCloud && row.name === name)?.settingKey;
    assert.ok(target && key);
    assert.equal((await routes(first).remove(target)).status, 200);
    const applyChoices = async (expected?: boolean | null) => {
      for (const [id, enabled] of [[reset, null], [grant, true]] as const) {
        const result = await toggle(new NextRequest('http://localhost', {
          method: 'POST', body: JSON.stringify({ skillName: key, enabled, ...(expected !== undefined ? { expected } : {}) }),
        }), { params: Promise.resolve({ id }) });
        assert.equal(result.status, 200);
      }
    };
    if (timing === 'before-repair') await applyChoices();
    fs.writeFileSync(file, original);
    closeDb();
    if (timing === 'after-repair') {
      for (const id of [reset, grant, kept]) {
        const before: ResolvedSkill | undefined = (await resolveSkills({ agentId: id })).find(item => item.settingKey === key);
        assert.equal(before?.enabled, false, id);
        assert.equal(before?.preference, false, id);
      }
      await applyChoices(false);
      closeDb();
    }
    for (const [id, enabled, preference] of [
      [reset, true, undefined],
      [grant, true, true],
      [kept, false, false],
      [control, true, undefined],
    ] as const) {
      const row: ResolvedSkill | undefined = (await resolveSkills({ agentId: id })).find(item => item.settingKey === key);
      assert.equal(row?.enabled, enabled, id);
      assert.equal(row?.preference, preference, id);
      const init = await prompt(id);
      for (const cmd of [first, second]) {
        assert.equal(init.includes('<name>' + cmd + '</name>'), enabled, `${id}:${cmd}`);
      }
    }
  });
}

test('in-place repair scopes pending opt-outs to installation targetId and declaration name', async () => {
  const name = 'legacy-inplace-scope';
  const first = name + '-first';
  const second = name + '-second';
  const unrelated = name + '-unrelated';
  const file = localSkill('.zerone', name + '/one', first);
  const original = fs.readFileSync(file);
  localSkill('.zerone', name + '/two', second);
  const dir = path.resolve(path.dirname(file), '..');
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  const [owner, bystander] = ['owner-' + name, 'bystander-' + name];
  saveAgentConfigs([owner, bystander].map(id => ({ id, config: { defaultSkills: [name] } })));
  addAgentSkill(owner, first, false);
  addAgentSkill(bystander, unrelated, false);
  fs.writeFileSync(file, '---\nname: ' + first + '\n---\nBody');
  for (const decl of [first, unrelated]) {
    const copy = localSkill('.agents', decl, decl);
    const target = (await resolveSkills({ includeContent: true })).find(row => row.filePath === copy)?.targetId;
    assert.ok(target);
    assert.equal((await routes(decl).remove(target)).status, 200);
  }
  // In-place repair matches `first` for owner, but ignores `unrelated` for bystander.
  fs.writeFileSync(file, original);
  closeDb();
  assert.equal((await resolveSkills({ agentId: owner })).find(item => item.isCloud && item.name === name)?.enabled, false);
  assert.equal((await resolveSkills({ agentId: bystander })).find(item => item.isCloud && item.name === name)?.enabled, true);
  assert.equal((await prompt(owner)).includes('<name>' + second + '</name>'), false);
  assert.equal((await prompt(bystander)).includes('<name>' + second + '</name>'), true);

  // Replacing the directory changes targetId, so old pending opt-outs no longer match.
  fs.renameSync(dir, path.join(process.env.ZERONE_DATA_DIR!, name + '-old'));
  localSkill('.zerone', name + '/one', first);
  localSkill('.zerone', name + '/two', second);
  closeDb();
  assert.equal((await resolveSkills({ agentId: owner })).find(item => item.isCloud && item.name === name)?.enabled, true);
  assert.equal((await prompt(owner)).includes('<name>' + second + '</name>'), true);
});

test('uninstalling an in-place repaired legacy package preserves pending opt-outs on restore', async t => {
  const name = 'legacy-inplace-uninstall-restore';
  const first = name + '-first';
  const second = name + '-second';
  const file = localSkill('.zerone', name + '/one', first);
  const original = fs.readFileSync(file);
  localSkill('.zerone', name + '/two', second);
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  const [kept, reset, grant, control] = ['kept', 'reset', 'grant', 'control'].map(role => role + '-' + name);
  saveAgentConfigs([kept, reset, grant, control].map(id => ({ id, config: { defaultSkills: [name] } })));
  for (const id of [kept, reset, grant]) addAgentSkill(id, first, false);
  fs.writeFileSync(file, '---\nname: ' + first + '\n---\nBody');
  const copy = localSkill('.agents', first, first);
  const initialRows = await resolveSkills({ includeContent: true });
  const localTarget = initialRows.find(row => row.filePath === copy)?.targetId;
  const key = initialRows.find(row => row.isCloud && row.name === name)?.settingKey;
  assert.ok(localTarget && key);
  assert.equal((await routes(first).remove(localTarget)).status, 200);
  fs.writeFileSync(file, original);
  closeDb();
  for (const [id, enabled] of [[reset, null], [grant, true]] as const) {
    const result = await toggle(new NextRequest('http://localhost', {
      method: 'POST', body: JSON.stringify({ skillName: key, enabled }),
    }), { params: Promise.resolve({ id }) });
    assert.equal(result.status, 200);
  }
  const cloudTarget = (await resolveSkills({ includeContent: true })).find(row => row.isCloud && row.name === name)?.targetId;
  assert.ok(cloudTarget);
  assert.equal((await routes(name).remove(cloudTarget)).status, 200);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM pending_skill_disables WHERE target_id = ?').pluck().get(cloudTarget), 0);
  const zip = await archive([first, second]);
  t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  const restored = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v2', restoreAgentId: control }),
  }));
  assert.equal(restored.status, 200);
  closeDb();
  for (const [id, enabled] of [[kept, false], [reset, true], [grant, true], [control, true]] as const) {
    const row = (await resolveSkills({ agentId: id })).find(item => item.isCloud && item.name === name);
    assert.equal(row?.enabled, enabled, id);
    const init = await prompt(id);
    for (const cmd of [first, second]) {
      assert.equal(init.includes('<name>' + cmd + '</name>'), enabled, `${id}:${cmd}`);
    }
  }
});

for (const mode of ['partial-never-repaired', 'partial-rebroken', 'all-broken'] as const) {
  test('uninstalling a broken legacy package preserves pending opt-outs on restore: ' + mode, async t => {
    const name = 'legacy-broken-uninstall-' + mode;
    const first = name + '-first';
    const second = name + '-second';
    const unrelated = name + '-unrelated';
    const file1 = localSkill('.zerone', name + '/one', first);
    const file2 = localSkill('.zerone', name + '/two', second);
    const original1 = fs.readFileSync(file1);
    getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
    const [kept, reset, grant, bystander, control] = ['kept', 'reset', 'grant', 'bystander', 'control'].map(role => role + '-' + name);
    saveAgentConfigs([kept, reset, grant, bystander, control].map(id => ({ id, config: { defaultSkills: [name] } })));
    for (const id of [kept, reset, grant]) addAgentSkill(id, first, false);
    addAgentSkill(bystander, unrelated, false);
    fs.writeFileSync(file1, '---\nname: ' + first + '\n---\nBody');
    const key = (await resolveSkills({ includeContent: true })).find(row => row.isCloud && row.name === name)?.settingKey;
    assert.ok(key);
    for (const decl of [first, unrelated]) {
      const copy = localSkill('.agents', decl, decl);
      const localTarget = (await resolveSkills({ includeContent: true })).find(row => row.filePath === copy)?.targetId;
      assert.ok(localTarget);
      assert.equal((await routes(decl).remove(localTarget)).status, 200);
    }
    if (mode === 'partial-rebroken') {
      fs.writeFileSync(file1, original1);
      closeDb();
    }
    for (const [id, enabled] of [[reset, null], [grant, true]] as const) {
      const result = await toggle(new NextRequest('http://localhost', {
        method: 'POST', body: JSON.stringify({
          skillName: key, enabled, ...(mode === 'partial-rebroken' ? { expected: false } : {}),
        }),
      }), { params: Promise.resolve({ id }) });
      assert.equal(result.status, 200);
    }
    if (mode === 'partial-rebroken') {
      fs.writeFileSync(file1, '---\nname: ' + first + '\n---\nBody');
      closeDb();
    } else if (mode === 'all-broken') {
      fs.writeFileSync(file2, '---\nname: ' + second + '\n---\nBody');
      closeDb();
    }
    const previewRes = await routes(name).preview();
    assert.equal(previewRes.status, 200);
    const { targetId: cloudTarget } = await previewRes.json();
    assert.ok(cloudTarget);
    assert.equal((await routes(name).remove(cloudTarget)).status, 200);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM pending_skill_disables WHERE target_id = ?').pluck().get(cloudTarget), 0);

    // An unrelated cloud package declaring `first` must never inherit `name`'s archived opt-outs.
    const sibling = 'sibling-' + mode;
    saveAgentConfigs([{ id: kept, config: { defaultSkills: [name, sibling] } }]);
    const siblingZip = await archive([first]);
    const v2Zip = await archive([first, second]);
    t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) =>
      new Response(String(url).includes('sibling') ? siblingZip : v2Zip));
    const siblingRes = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST', body: JSON.stringify({ name: sibling, url: 'https://example.test/sibling.zip', type: 'expert', fileHash: 's1' }),
    }));
    assert.equal(siblingRes.status, 200);
    assert.equal((await resolveSkills({ agentId: kept })).find(item => item.isCloud && item.name === sibling)?.enabled, true);
    const siblingPreview = await (await routes(sibling).preview()).json();
    assert.equal((await routes(sibling).remove(siblingPreview.targetId)).status, 200);

    const restored = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v2', restoreAgentId: control }),
    }));
    assert.equal(restored.status, 200);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM uninstalled_pending_skill_disables WHERE package_name = ?').pluck().get(name), 0);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM uninstalled_skill_disables WHERE skill_name = ?').pluck().get(name), 0);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM cloud_skill_uninstalls WHERE skill_name = ?').pluck().get(name), 0);
    closeDb();
    for (const [id, enabled] of [
      [kept, false], [reset, true], [grant, true], [bystander, true], [control, true],
    ] as const) {
      const row = (await resolveSkills({ agentId: id })).find(item => item.isCloud && item.name === name);
      assert.equal(row?.enabled, enabled, id);
      const init = await prompt(id);
      for (const cmd of [first, second]) {
        assert.equal(init.includes('<name>' + cmd + '</name>'), enabled, `${id}:${cmd}`);
      }
    }

    // A second uninstall + restore cycle keeps the restored disables and leaves no stale uninstall state.
    const secondTarget = (await resolveSkills({ includeContent: true })).find(row => row.isCloud && row.name === name)?.targetId;
    assert.ok(secondTarget);
    assert.equal((await routes(name).remove(secondTarget)).status, 200);
    const restoredAgain = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v3', restoreAgentId: control }),
    }));
    assert.equal(restoredAgain.status, 200);
    closeDb();
    assert.equal((await resolveSkills({ agentId: kept })).find(item => item.isCloud && item.name === name)?.enabled, false);
    assert.equal((await resolveSkills({ agentId: reset })).find(item => item.isCloud && item.name === name)?.enabled, true);
    assert.equal((await resolveSkills({ agentId: grant })).find(item => item.isCloud && item.name === name)?.enabled, true);
  });
}

test('uninstalling a complete repaired legacy package does not carry unrelated pending opt-outs into new v2 declarations', async t => {
  const name = 'legacy-complete-uninstall-new-decl';
  const first = name + '-first';
  const second = name + '-second';
  const unrelated = name + '-unrelated';
  const file = localSkill('.zerone', name + '/one', first);
  const original = fs.readFileSync(file);
  localSkill('.zerone', name + '/two', second);
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  const [owner, bystander, control] = ['owner', 'bystander', 'control'].map(role => role + '-' + name);
  saveAgentConfigs([owner, bystander, control].map(id => ({ id, config: { defaultSkills: [name] } })));
  addAgentSkill(owner, first, false);
  addAgentSkill(bystander, unrelated, false);
  fs.writeFileSync(file, '---\nname: ' + first + '\n---\nBody');
  for (const decl of [first, unrelated]) {
    const copy = localSkill('.agents', decl, decl);
    const localTarget = (await resolveSkills({ includeContent: true })).find(row => row.filePath === copy)?.targetId;
    assert.ok(localTarget);
    assert.equal((await routes(decl).remove(localTarget)).status, 200);
  }
  fs.writeFileSync(file, original);
  closeDb();
  const cloudTarget = (await resolveSkills({ includeContent: true })).find(row => row.isCloud && row.name === name)?.targetId;
  assert.ok(cloudTarget);
  assert.equal((await routes(name).remove(cloudTarget)).status, 200);
  const zip = await archive([first, second, unrelated]);
  t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  const restored = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v2', restoreAgentId: control }),
  }));
  assert.equal(restored.status, 200);
  closeDb();
  assert.equal((await resolveSkills({ agentId: owner })).find(item => item.isCloud && item.name === name)?.enabled, false);
  assert.equal((await resolveSkills({ agentId: bystander })).find(item => item.isCloud && item.name === name)?.enabled, true);
  assert.equal((await prompt(bystander)).includes('<name>' + unrelated + '</name>'), true);
});

for (const outcome of ['restore-full', 'restore-without-first', 'upgrade'] as const) {
  test('removing one confirmed declaration file before uninstall/upgrade preserves opt-outs: ' + outcome, async t => {
    const name = 'legacy-removed-confirmed-' + outcome;
    const first = name + '-first';
    const second = name + '-second';
    const file = localSkill('.zerone', name + '/one', first);
    const original = fs.readFileSync(file);
    localSkill('.zerone', name + '/two', second);
    getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
    const [kept, reset, grant, control] = ['kept', 'reset', 'grant', 'control'].map(role => role + '-' + name);
    saveAgentConfigs([kept, reset, grant, control].map(id => ({ id, config: { defaultSkills: [name] } })));
    for (const id of [kept, reset, grant]) addAgentSkill(id, first, false);
    fs.writeFileSync(file, '---\nname: ' + first + '\n---\nBody');
    const copy = localSkill('.agents', first, first);
    const initialRows = await resolveSkills({ includeContent: true });
    const localTarget = initialRows.find(row => row.filePath === copy)?.targetId;
    const key = initialRows.find(row => row.isCloud && row.name === name)?.settingKey;
    assert.ok(localTarget && key);
    assert.equal((await routes(first).remove(localTarget)).status, 200);

    // Repair in-place, apply cloud choices, and verify kept is disabled before removing `first`.
    fs.writeFileSync(file, original);
    closeDb();
    for (const [id, enabled] of [[reset, null], [grant, true]] as const) {
      const result = await toggle(new NextRequest('http://localhost', {
        method: 'POST', body: JSON.stringify({ skillName: key, enabled, expected: false }),
      }), { params: Promise.resolve({ id }) });
      assert.equal(result.status, 200);
    }
    assert.equal((await resolveSkills({ agentId: kept })).find(item => item.isCloud && item.name === name)?.enabled, false);
    assert.equal((await prompt(kept)).includes('<name>' + second + '</name>'), false);

    // Move `first` away while keeping `second` and the same installation targetId.
    fs.renameSync(file, file + '.away');
    closeDb();
    assert.equal((await resolveSkills({ agentId: kept })).find(item => item.isCloud && item.name === name)?.enabled, false);
    assert.equal((await prompt(kept)).includes('<name>' + second + '</name>'), false);

    const cloudTarget = (await resolveSkills({ includeContent: true })).find(row => row.isCloud && row.name === name)?.targetId;
    assert.ok(cloudTarget);
    const published = outcome === 'restore-without-first' ? [second] : [first, second];
    if (outcome === 'upgrade') {
      await confirmLegacyUpgrade(t, name, published);
      assert.equal(getDb().prepare('SELECT COUNT(*) FROM legacy_installation_declarations WHERE target_id = ?').pluck().get(cloudTarget), 0);
    } else {
      assert.equal((await routes(name).remove(cloudTarget)).status, 200);
      assert.equal(getDb().prepare('SELECT COUNT(*) FROM pending_skill_disables WHERE target_id = ?').pluck().get(cloudTarget), 0);
      assert.equal(getDb().prepare('SELECT COUNT(*) FROM legacy_installation_declarations WHERE target_id = ?').pluck().get(cloudTarget), 0);
      const zip = await archive(published);
      t.mock.method(globalThis, 'fetch', async () => new Response(zip));
      const restored = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
        method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v2', restoreAgentId: control }),
      }));
      assert.equal(restored.status, 200);
      closeDb();
    }
    for (const [id, enabled] of [[kept, false], [reset, true], [grant, true], [control, true]] as const) {
      const row = (await resolveSkills({ agentId: id })).find(item => item.isCloud && item.name === name);
      assert.equal(row?.enabled, enabled, id);
      const init = await prompt(id);
      for (const cmd of published) {
        assert.equal(init.includes('<name>' + cmd + '</name>'), enabled, `${id}:${cmd}`);
      }
    }
  });
}

test('confirmed declaration history survives moving file away before local uninstall and stays scoped to targetId', async t => {
  const name = 'legacy-confirmed-before-move';
  const first = name + '-first';
  const second = name + '-second';
  const file = localSkill('.zerone', name + '/one', first);
  localSkill('.zerone', name + '/two', second);
  const dir = path.resolve(path.dirname(file), '..');
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  const [kept, control] = ['kept-' + name, 'control-' + name];
  saveAgentConfigs([kept, control].map(id => ({ id, config: { defaultSkills: [name] } })));
  addAgentSkill(kept, first, false);

  // Initial discovery confirms `first` and `second` on this installation targetId.
  assert.equal((await resolveSkills({ agentId: kept })).find(item => item.isCloud && item.name === name)?.enabled, false);

  // Move `first` away BEFORE uninstalling the local copy of `first`.
  fs.renameSync(file, file + '.away');
  const copy = localSkill('.agents', first, first);
  const localTarget = (await resolveSkills({ includeContent: true })).find(row => row.filePath === copy)?.targetId;
  assert.ok(localTarget);
  assert.equal((await routes(first).remove(localTarget)).status, 200);
  closeDb();

  // Still disabled while `first` is away, and after uninstall + restore.
  assert.equal((await resolveSkills({ agentId: kept })).find(item => item.isCloud && item.name === name)?.enabled, false);
  assert.equal((await prompt(kept)).includes('<name>' + second + '</name>'), false);

  // Replacing the directory changes targetId, so confirmed history from the old directory does not apply.
  const moved = path.join(process.env.ZERONE_DATA_DIR!, name + '-orig');
  fs.renameSync(dir, moved);
  localSkill('.zerone', name + '/two', second);
  closeDb();
  assert.equal((await resolveSkills({ agentId: kept })).find(item => item.isCloud && item.name === name)?.enabled, true);

  // Put the original installation back (restoring original targetId), then uninstall + restore v2.
  fs.rmSync(dir, { recursive: true });
  fs.renameSync(moved, dir);
  closeDb();
  const cloudTarget = (await resolveSkills({ includeContent: true })).find(row => row.isCloud && row.name === name)?.targetId;
  assert.ok(cloudTarget);
  assert.equal((await routes(name).remove(cloudTarget)).status, 200);
  const zip = await archive([first, second]);
  t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  const restored = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v2', restoreAgentId: control }),
  }));
  assert.equal(restored.status, 200);
  closeDb();
  assert.equal((await resolveSkills({ agentId: kept })).find(item => item.isCloud && item.name === name)?.enabled, false);
  assert.equal((await prompt(kept)).includes('<name>' + second + '</name>'), false);
  assert.equal((await resolveSkills({ agentId: control })).find(item => item.isCloud && item.name === name)?.enabled, true);
  assert.equal((await prompt(control)).includes('<name>' + second + '</name>'), true);
});

for (const mode of ['intact', 'repaired', 'removed-one', 'broken-partial'] as const) {
  test('uninstalling and restoring with a same-named local copy preserves cloud resets and explicit grants: ' + mode, async t => {
    const name = 'legacy-kept-local-' + mode;
    const first = name + '-first';
    const second = name + '-second';
    const file = localSkill('.zerone', name + '/one', first);
    const original = fs.readFileSync(file);
    localSkill('.zerone', name + '/two', second);
    getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
    const [kept, reset, grant, resetDisabled, unboundGrant, unboundReset, control] = [
      'kept', 'reset', 'grant', 'reset-disabled', 'unbound-grant', 'unbound-reset', 'control',
    ].map(role => role + '-' + name);
    saveAgentConfigs([
      ...[kept, reset, grant, resetDisabled, control].map(id => ({ id, config: { defaultSkills: [name] } })),
      ...[unboundGrant, unboundReset].map(id => ({ id, config: { defaultSkills: [] } })),
    ]);
    for (const id of [kept, reset, grant, resetDisabled, unboundGrant, unboundReset]) addAgentSkill(id, first, false);
    if (mode !== 'intact') fs.writeFileSync(file, '---\nname: ' + first + '\n---\nBody');
    localSkill('.agents', first, first);
    if (mode === 'repaired' || mode === 'removed-one') {
      fs.writeFileSync(file, original);
      closeDb();
    }
    const key = (await resolveSkills({ includeContent: true })).find(row => row.isCloud && row.name === name)?.settingKey;
    assert.ok(key);
    for (const [id, enabled] of [
      [reset, null], [grant, true], [resetDisabled, null], [resetDisabled, false], [unboundGrant, true], [unboundReset, null],
    ] as const) {
      const result = await toggle(new NextRequest('http://localhost', {
        method: 'POST', body: JSON.stringify({ skillName: key, enabled }),
      }), { params: Promise.resolve({ id }) });
      assert.equal(result.status, 200);
    }
    const assertState = async (expectSecondInSdk: boolean) => {
      for (const [id, enabled, preference] of [
        [kept, false, false],
        [reset, true, undefined],
        [grant, true, true],
        [resetDisabled, false, false],
        [unboundGrant, true, true],
        [unboundReset, false, undefined],
        [control, true, undefined],
      ] as const) {
        const rows = await resolveSkills({ agentId: id });
        const cloudRow = rows.find(item => item.isCloud && item.name === name);
        assert.equal(cloudRow?.enabled, enabled, `${id}:cloud:enabled`);
        if (id !== control && id !== kept) assert.equal(cloudRow?.preference, preference, `${id}:cloud:pref`);
        const localRow = rows.find(item => !item.isCloud && item.name === first);
        assert.equal(localRow?.enabled, true, `${id}:local:enabled`);
        if (expectSecondInSdk) {
          const init = await prompt(id);
          assert.equal(init.includes('<name>' + second + '</name>'), enabled, `${id}:sdk:${second}`);
        }
      }
    };
    if (mode !== 'broken-partial') await assertState(true);
    if (mode === 'removed-one') {
      fs.renameSync(file, file + '.away');
      closeDb();
    }

    const cloudTarget = (await resolveSkills({ includeContent: true })).find(row => row.isCloud && row.name === name)?.targetId;
    assert.ok(cloudTarget);
    assert.equal((await routes(name).remove(cloudTarget)).status, 200);

    // An unrelated cloud package declaring `first` must not inherit `name`'s cloud choices.
    const sibling = 'kept-local-sibling-' + mode;
    saveAgentConfigs([{ id: grant, config: { defaultSkills: [name] } }]);
    const siblingZip = await archive([first]);
    const v2Zip = await archive([first, second]);
    t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) =>
      new Response(String(url).includes('sibling') ? siblingZip : v2Zip));
    const siblingRes = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST', body: JSON.stringify({ name: sibling, url: 'https://example.test/sibling.zip', type: 'expert', fileHash: 's1' }),
    }));
    assert.equal(siblingRes.status, 200);
    assert.equal((await resolveSkills({ agentId: grant })).find(item => item.isCloud && item.name === sibling)?.enabled, false);
    const siblingPreview = await (await routes(sibling).preview()).json();
    assert.equal((await routes(sibling).remove(siblingPreview.targetId)).status, 200);

    // Restore v2 with both declarations and verify cloud choices + untouched local disables.
    const restored = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v2', restoreAgentId: control }),
    }));
    assert.equal(restored.status, 200);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM uninstalled_skill_choices WHERE skill_name = ?').pluck().get(name), 0);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM uninstalled_skill_disables WHERE skill_name = ?').pluck().get(name), 0);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM uninstalled_pending_skill_disables WHERE package_name = ?').pluck().get(name), 0);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM cloud_skill_uninstalls WHERE skill_name = ?').pluck().get(name), 0);
    closeDb();
    await assertState(true);

    // Verify `reset` still follows defaultSkills dynamically (not hardcoded as an explicit grant).
    saveAgentConfigs([{ id: reset, config: { defaultSkills: [] } }]);
    assert.equal((await resolveSkills({ agentId: reset })).find(item => item.isCloud && item.name === name)?.enabled, false);
    saveAgentConfigs([{ id: reset, config: { defaultSkills: [name] } }]);
    assert.equal((await resolveSkills({ agentId: reset })).find(item => item.isCloud && item.name === name)?.enabled, true);

    // Second uninstall + manual reinstall (without restoreAgentId) preserves the exact same states.
    const v2Target = (await resolveSkills({ includeContent: true })).find(row => row.isCloud && row.name === name)?.targetId;
    assert.ok(v2Target);
    assert.equal((await routes(name).remove(v2Target)).status, 200);
    const restoredV3 = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST', body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v3' }),
    }));
    assert.equal(restoredV3.status, 200);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM uninstalled_skill_choices WHERE skill_name = ?').pluck().get(name), 0);
    closeDb();
    await assertState(true);
  });
}

for (const scenario of ['same', 'replacement', 'unrelated', 'renamed', 'manifest', 'new-only']) {
  test('uninstall while a differently named expert declaration is missing: ' + scenario, async t => {
    const name = 'bundle-' + scenario;
    const declaration = 'expert-local-' + scenario;
    const file = localSkill('.zerone', name, scenario === 'new-only' ? name + '-old' : declaration);
    const dir = path.dirname(file);
    fs.writeFileSync(path.join(dir, '.version'), 'v1');
    const agents = ['A', 'B', 'C'].map(id => id + '-' + name);
    saveAgentConfigs(agents.map(id => ({ id, config: { defaultSkills: [name] } })));
    for (const id of agents.slice(0, 2)) addAgentSkill(id, declaration, false);
    const copy = localSkill('.agents', declaration, declaration);
    fs.renameSync(file, file + '.away');
    const target = (await resolveSkills({ includeContent: true })).find(row => row.filePath === copy)!.targetId!;
    assert.ok(target);
    const api = routes(declaration);
    assert.equal((await api.preview(target)).status, 200);
    assert.equal((await api.remove(target)).status, 200);
    assert.equal(fs.existsSync(copy), false);
    assert.equal(getCloudSkill(name), null);
    closeDb();

    if (scenario === 'replacement') {
      fs.renameSync(dir, path.join(process.env.ZERONE_DATA_DIR!, name));
      localSkill('.zerone', name, declaration);
      fs.writeFileSync(path.join(dir, '.version'), 'v1');
    } else if (scenario !== 'unrelated' && scenario !== 'manifest') fs.renameSync(file + '.away', file);
    const published = scenario === 'unrelated' || scenario === 'renamed' ? name + '-new' : declaration;
    await confirmLegacyUpgrade(t, name, published);
    for (const id of agents) {
      const enabled = id === agents[2] || scenario === 'replacement' || scenario === 'unrelated' || scenario === 'new-only';
      const row = (await resolveSkills({ agentId: id })).find(item => item.isCloud && item.name === name);
      assert.equal(row?.enabled, enabled);
      assert.equal((await prompt(id)).includes('<name>' + published + '</name>'), enabled);
    }
  });
}

for (const renamed of [true, false]) {
  test('direct marker upgrade preserves old declaration opt-outs, renamed=' + renamed, async t => {
    const name = 'direct-bundle-' + renamed;
    const original = name + '-old';
    const published = renamed ? name + '-new' : original;
    const file = localSkill('.zerone', name, original);
    fs.writeFileSync(path.join(path.dirname(file), '.version'), 'v1');
    const agents = ['A', 'B', 'C'].map(id => id + '-' + name);
    saveAgentConfigs(agents.map(id => ({ id, config: { defaultSkills: [name] } })));
    for (const id of agents.slice(0, 2)) addAgentSkill(id, original, false);
    if (renamed) {
      // This bare switch predates the package's use of the new name.
      const localOwner = 'D-' + name;
      saveAgentConfigs([{ id: localOwner, config: { defaultSkills: [name] } }]);
      addAgentSkill(localOwner, published, false);
      agents.push(localOwner);
    }
    await confirmLegacyUpgrade(t, name, published);
    const key = getCloudSkill(name)!.settingKey;
    for (const id of agents) {
      const enabled = !agents.slice(0, 2).includes(id);
      const row = (await resolveSkills({ agentId: id })).find(item => item.isCloud && item.name === name);
      assert.equal(row?.enabled, enabled, id);
      assert.equal((await prompt(id)).includes('<name>' + published + '</name>'), enabled);
      const switches = getAgentSkills(id);
      for (const skillName of [key, original]) {
        assert.equal(switches.find(item => item.skillName === skillName)?.enabled, enabled ? undefined : false);
      }
    }
  });
}
