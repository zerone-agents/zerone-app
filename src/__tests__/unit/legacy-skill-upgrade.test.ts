import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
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

test('hourly refresh cannot reinstall an explicitly removed default expert', async t => {
  const name = 'removed-expert';
  const pkg = legacyPackage(name);
  const { agentId } = pkg;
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
  const preview = await pkg.usage();
  assert.equal((await pkg.remove('targetId=' + encodeURIComponent(preview.targetId))).status, 200);
  closeDb();
  const zip = await archive(pkg.sdkName);
  let downloads = 0;
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { electronAPI: { agents: {
    fetch: async (url: string) => ({ ok: true, data: { success: true, data: url === '/api/v1/agents'
      ? { agents: [{ name: agentId, skills: [name] }] } : meta } }),
  } } } });
  t.after(() => {
    stopAgentUpdater();
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url === meta.url) { downloads++; return new Response(zip); }
    const request = new NextRequest(new Request('http://localhost' + url, init));
    const route = request.nextUrl.pathname;
    requests.push(route);
    if (route === '/api/agents/activation-states') return activation();
    if (route === '/api/agents/persist-configs') return persist(request);
    if (route.endsWith('/initialize-skills')) return initialize(request, params);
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
  assert.equal((await install(false)).status, 200);
  assert.equal(downloads, 1);
  assert.ok((await prompt(agentId)).includes('<name>' + pkg.sdkName + '</name>'));
});
