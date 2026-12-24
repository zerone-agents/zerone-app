import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { RestoreDefaultSkill } from '../../components/agents/RestoreDefaultSkill';
import Database from 'better-sqlite3';
import JSZip from 'jszip';
import { POST as changeVersion } from '../../app/api/skills/[name]/versions/route';
import { GET as installedList } from '../../app/api/skills/installed/route';
import { POST as installCloud } from '../../app/api/skills/install-cloud/route';
import { POST as initialize } from '../../app/api/agents/[id]/initialize-skills/route';
import { GET as checkInstalled } from '../../app/api/skills/check-installed/route';
import { POST as persist } from '../../app/api/agents/persist-configs/route';
import { GET as activation } from '../../app/api/agents/activation-states/route';
import { startAgentUpdater, stopAgentUpdater } from '../../lib/remote-agents';
import { NextRequest } from 'next/server';
import { createAgent } from '@zerone-agent/agent-sdk';
import { GET, DELETE } from '../../app/api/skills/[name]/route';
import { GET as settings, POST as toggle } from '../../app/api/agents/[id]/skills/route';
import { GET as list } from '../../app/api/skills/route';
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
    agent: agentOptions.agent, cwd: agentOptions.cwd, settingSources: agentOptions.settingSources,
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
    const key = getCloudSkill(name)!.settingKey;
    assert.notEqual(key, name);
    assert.equal(getAgentSkills(other).find(s => s.skillName === key)?.enabled, false);
    assert.equal(getAgentSkills(other).find(s => s.skillName === name)?.enabled, true);
    const settings = getAgentSkills(pkg.agentId);
    assert.equal(settings.find(s => s.skillName === key)?.enabled, false);
    assert.ok(!settings.some(s => s.skillName === pkg.sdkName));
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
  assert.deepEqual(preview.agents, ['exclusive']);
  assert.equal((await api.remove(preview.targetId)).status, 200);
  assert.ok(fs.existsSync(keep));
  assert.deepEqual(getAgentSkills('exclusive'), []);
  assert.deepEqual(getAgentSkills('shared'), [{ skillName: shared, enabled: false }]);
  assert.ok(!(await prompt('shared')).includes('<name>' + shared + '</name>'));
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

async function archive(name: string) {
  const zip = new JSZip();
  zip.file('SKILL.md', `---\nname: ${name}\ndescription: Package\n---\nBody`);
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
  assert.equal(getAgentSkills(pkg.agentId).find(s => s.skillName === getCloudSkill(name)?.settingKey)?.enabled, false);
});

test('a UUID-backed package does not own the matching legacy bare alias', async () => {
  const pkg = legacyPackage('legacy-alias');
  addAgentSkill(pkg.agentId, pkg.sdkName, false);
  localSkill('.zerone', pkg.sdkName, 'another-expert');
  upsertCloudSkill(pkg.sdkName, null, 'expert');
  const key = getCloudSkill(pkg.sdkName)!.settingKey;
  addAgentSkill(pkg.agentId, key, true);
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
  const key = getCloudSkill(name)!.settingKey;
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
  assert.ok(requests.includes('/api/agents/' + agentId + '/initialize-skills'));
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
  assert.ok(requests.includes('/api/agents/' + other + '/initialize-skills'));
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
  assert.notEqual(getCloudSkill(name)?.settingKey, name);
  const other = await prompt(bound);
  assert.ok(!other.includes('<name>' + name + '</name>'));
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
    const key = getCloudSkill(name)!.settingKey;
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
    const current = getCloudSkill(name)!.settingKey;
    assert.equal(getAgentSkills(pkg.agentId).find(s => s.skillName === current)?.enabled, false);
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
  const other = localSkill('.agents', 'original-copy', localName);
  saveAgentConfigs([{ id: agentId, config: { defaultSkills: [name] } }]);
  await prompt(agentId);
  setAgentSkillEnabled(agentId, localName, false);
  const zip = await archive('cloud-original');
  t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  assert.equal((await requestInstall(name, 'v1')).status, 200);
  const initial = await prompt(agentId);
  assert.ok(initial.includes('<name>cloud-original</name>'));
  assert.ok(!initial.includes('<name>' + localName + '</name>'));
  const original = await (await routes(name).preview()).json();
  const cloud = getCloudSkill(name)!;
  fs.renameSync(original.directory, path.join(process.env.ZERONE_DATA_DIR!, name));
  const file = localSkill('.zerone', name, localName);
  closeDb();
  assert.ok(!(await prompt(agentId)).includes('<name>' + localName + '</name>'));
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
  assert.equal(getAgentSkills(agentId).find(row => row.skillName === cloud.settingKey)?.enabled, true);
  assert.deepEqual(getCloudSkill(name), cloud);
});

test('switching expert versions preserves disabled and unbound Agent restrictions and rolls back on failure', async t => {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  const name = 'versioned-expert';
  const disabled = 'version-disabled';
  const unbound = 'version-unbound';
  const bound = 'version-bound';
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
