import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { GET as menu } from '../../app/api/skills/route';
import { DELETE as uninstall, GET as usage } from '../../app/api/skills/[name]/route';
import { POST as addDefault } from '../../app/api/agents/add-skill-default/route';
import { POST as initialize } from '../../app/api/agents/[id]/initialize-skills/route';
import { POST as toggle } from '../../app/api/agents/[id]/skills/route';
import { createAgent, type AgentOptions } from '@zerone-agent/agent-sdk';
import { resolveAgentStreamConfig } from '../../lib/agent-client/resolve-config';
import { addAgentSkill, getAgentSkills, getCloudSkill, saveAgentConfigs, setAgentActivationState, setAgentSkillEnabled, upsertCloudSkill } from '../../lib/db';
import { resolveSkills } from '../../lib/skill-resolver';
import { FileMemoryProvider } from '../../lib/memory/file-provider';

// Stop at init, before the first model request.
async function systemPrompt(options: AgentOptions) {
  const agent = createAgent({
    agent: options.agent, cwd: options.cwd, settingSources: options.settingSources,
    extraUserSkillDirs: options.extraUserSkillDirs,
    sessionId: 'same-sdk', persistSession: false, enableFileRevert: false,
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

test('the next query discovers user skills without overriding per-agent choices', async () => {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(process.env.USERPROFILE, process.env.HOME);
  assert.equal(os.homedir(), process.env.HOME);
  const cwd = process.env.ZERONE_DATA_DIR!;
  const install = (root: string, name: string, declared = name) => {
    const dir = path.join(root, 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${declared}\ndescription: Test skill\n---\nBody`, { flag: 'wx' });
  };
  saveAgentConfigs([
    { id: 'parent', config: { allowedTools: ['*'], defaultSkills: ['expert', 'bound-package'] }, subagents: ['child'] },
    { id: 'child', config: {} },
  ]);
  const query = async () => (await resolveAgentStreamConfig({
    sessionId: 'same-session', sdkSessionId: 'same-sdk', prompt: 'continue',
    workingDirectory: cwd, agentId: 'parent',
  }, new FileMemoryProvider(), () => {})).agentOptions;

  assert.ok(!(await query()).agent?.availableSkills?.includes('fresh'));
  install(path.join(os.homedir(), '.agents'), 'fresh');
  install(path.join(os.homedir(), '.zerone'), 'expert');
  install(path.join(cwd, '.agents'), 'local-only');
  upsertCloudSkill('expert', null, 'expert');
  install(path.join(os.homedir(), '.zerone'), 'expert-cloud', 'expert-local');
  upsertCloudSkill('expert-cloud', null, 'expert');
  const expertKey = getCloudSkill('expert-cloud')!.settingKey;
  addAgentSkill('parent', expertKey, false);
  addAgentSkill('child', expertKey, false);
  const settings = await resolveSkills({ agentId: 'parent' });
  assert.equal(settings.find(s => s.name === 'expert-cloud')?.enabled, false);
  assert.ok(!settings.some(s => s.name === 'expert-local'));
  install(path.join(os.homedir(), '.zerone'), 'bound-package', 'bound-local');
  upsertCloudSkill('bound-package', null, 'expert');
  const next = await query();
  const nextPrompt = await systemPrompt(next);
  assert.doesNotMatch(nextPrompt, /<name>expert-local<\/name>/);
  for (const id of ['parent', 'child']) {
    assert.ok(!getAgentSkills(id).some(s => s.skillName === 'expert-local'));
  }
  assert.match(nextPrompt, /<name>fresh<\/name>/);
  assert.match(nextPrompt, /<name>bound-local<\/name>/);
  assert.ok(next.agent?.availableSkills?.includes('fresh'));
  assert.ok(next.agent?.availableSkills?.includes('expert'));
  assert.ok(!getAgentSkills('parent').some(s => s.skillName === 'local-only'));
  const child = next.subAgents?.child.capabilities?.skills?.map(s => s.name);
  assert.ok(child?.includes('fresh'));
  assert.ok(!child?.includes('expert'));
  assert.ok(!child?.includes('expert-local'));
  assert.ok(!child?.includes('bound-local'));
  assert.ok(child?.includes('local-only'));

  setAgentSkillEnabled('parent', expertKey, true);
  assert.match(await systemPrompt(await query()), /<name>expert-local<\/name>/);
  setAgentSkillEnabled('parent', expertKey, false);
  // A stale alias from an earlier sync must not bypass the disabled installation.
  addAgentSkill('parent', 'expert-local', true);
  setAgentSkillEnabled('parent', 'fresh', false);
  setAgentSkillEnabled('parent', getCloudSkill('expert')!.settingKey, false);
  install(path.join(os.homedir(), '.agents'), 'later');
  const again = await query();
  const prompt = await systemPrompt(again);
  assert.match(prompt, /<name>later<\/name>/);
  assert.doesNotMatch(prompt, /<name>(fresh|expert|expert-local)<\/name>/);
  assert.ok(again.agent?.availableSkills?.includes('later'));
  assert.ok(!again.agent?.availableSkills?.includes('fresh'));
  assert.ok(!again.agent?.availableSkills?.includes('expert'));
  assert.ok(again.subAgents?.child.availableSkills?.includes('fresh'));
});

test('a disabled local skill survives a cloud package shadowing its declaration', async () => {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  const agentId = 'collision';
  const name = 'shared-name';
  const pkg = 'cloud-package';
  const writeSkill = (dir: string, description: string) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nBody`, { flag: 'wx' });
  };
  const local = path.join(os.homedir(), '.agents', 'skills', name);
  writeSkill(local, 'Local copy');
  saveAgentConfigs([{ id: agentId, config: { defaultSkills: [pkg] } }]);
  const query = async () => (await resolveAgentStreamConfig({
    agentId, sessionId: agentId, prompt: 'continue', workingDirectory: process.env.ZERONE_DATA_DIR,
  }, new FileMemoryProvider(), () => {})).agentOptions;
  const enabled = (key: string) => getAgentSkills(agentId).find(s => s.skillName === key)?.enabled;
  const result = await toggle(new NextRequest('http://localhost/api/agents/collision/skills', {
    method: 'POST', body: JSON.stringify({ skillName: name, enabled: false }),
  }), { params: Promise.resolve({ id: agentId }) });
  assert.equal(result.status, 200);
  assert.equal(enabled(name), false);

  writeSkill(path.join(os.homedir(), '.zerone', 'skills', pkg), 'Cloud copy');
  upsertCloudSkill(pkg, null, 'expert');
  const cloudKey = getCloudSkill(pkg)!.settingKey;
  addAgentSkill(agentId, cloudKey, true);
  const response = await menu(new NextRequest('http://localhost/api/skills?agent_id=collision'));
  assert.equal(response.status, 200);
  assert.equal(enabled(name), false);
  assert.equal(enabled(cloudKey), true);
  const settings = await resolveSkills({ agentId });
  assert.equal(settings.find(s => s.name === name)?.enabled, false);
  assert.equal(settings.find(s => s.name === pkg)?.enabled, true);
  assert.match(await systemPrompt(await query()), /<description>Cloud copy<\/description>/);
  assert.equal(enabled(name), false);
  assert.equal(enabled(cloudKey), true);

  const removed = await uninstall(new NextRequest('http://localhost/api/skills/' + pkg, {
    method: 'DELETE',
  }), { params: Promise.resolve({ name: pkg }) });
  assert.equal(removed.status, 200);
  assert.ok(fs.existsSync(path.join(local, 'SKILL.md')));
  assert.doesNotMatch(await systemPrompt(await query()), /<name>shared-name<\/name>/);
  assert.equal(enabled(name), false);
});

test('a local declaration cannot grant a cloud package with the same installation name', async () => {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  const pkg = 'bundle';
  const sdkName = 'expert-in-bundle';
  const parent = 'local-parent';
  const child = 'local-child';
  const bound = 'cloud-owner';
  saveAgentConfigs([
    { id: parent, config: { allowedTools: ['*'] }, subagents: [child] },
    { id: child, config: {} },
    { id: bound, config: { defaultSkills: [pkg] } },
  ]);
  const query = async (agentId: string) => (await resolveAgentStreamConfig({
    agentId, sessionId: agentId, prompt: 'continue', workingDirectory: process.env.ZERONE_DATA_DIR,
  }, new FileMemoryProvider(), () => {})).agentOptions;
  const write = (source: string, name: string) => {
    const dir = path.join(os.homedir(), source, 'skills', pkg);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\nBody`, { flag: 'wx' });
    return path.join(dir, 'SKILL.md');
  };
  const local = write('.agents', pkg);
  await query(parent);
  for (const id of [parent, child]) assert.equal(getAgentSkills(id).find(s => s.skillName === pkg)?.enabled, true);
  write('.zerone', sdkName);
  upsertCloudSkill(pkg, null, 'expert');
  assert.ok((await query(bound)).agent?.availableSkills?.includes(sdkName));

  setAgentActivationState(parent, true);
  const seeded = await addDefault(new NextRequest('http://localhost/api/agents/add-skill-default', {
    method: 'POST', body: JSON.stringify({ skillName: pkg }),
  }));
  assert.equal(seeded.status, 200);
  const after = await query(parent);
  const prompt = await systemPrompt(after);
  assert.match(prompt, /<name>bundle<\/name>/);
  assert.doesNotMatch(prompt, /<name>expert-in-bundle<\/name>/);
  const childNames = after.subAgents?.[child].capabilities?.skills?.map(s => s.name);
  assert.ok(childNames?.includes(pkg));
  assert.ok(!childNames?.includes(sdkName));
  const menuNames = async () => {
    const res = await menu(new NextRequest('http://localhost/api/skills?agent_id=' + parent));
    assert.equal(res.status, 200);
    return (await res.json()).skills.map((s: { name: string }) => s.name) as string[];
  };
  assert.ok((await menuNames()).includes(pkg));
  assert.ok(!(await menuNames()).includes(sdkName));
  const settings = (await resolveSkills({ agentId: parent })).filter(s => s.name === pkg);
  assert.equal(settings.length, 2);
  const cloud = settings.find(s => s.source === 'zerone')!;
  assert.equal(cloud.enabled, false);
  assert.equal(settings.find(s => s.source === 'global')?.enabled, true);
  const change = async (enabled: boolean) => {
    const response = await toggle(new NextRequest('http://localhost/api/agents/' + parent + '/skills', {
      method: 'POST', body: JSON.stringify({ skillName: cloud.settingKey, enabled }),
    }), { params: Promise.resolve({ id: parent }) });
    assert.equal(response.status, 200);
  };
  await change(true);
  assert.ok((await menuNames()).includes(sdkName));
  assert.ok((await query(parent)).agent?.availableSkills?.includes(sdkName));
  await change(false);
  const initialized = await initialize(new NextRequest('http://localhost/api/agents/local-parent/initialize-skills', {
    method: 'POST',
  }), { params: Promise.resolve({ id: parent }) });
  assert.equal(initialized.status, 200);
  assert.ok((await menuNames()).includes(pkg));
  assert.ok(!(await menuNames()).includes(sdkName));
  fs.renameSync(local, local + '.hidden');
  assert.ok(!(await query(parent)).agent?.availableSkills?.includes(sdkName));
  assert.ok(!(await query(child)).agent?.availableSkills?.includes(sdkName));
  fs.renameSync(local + '.hidden', local);
  const endpoint = 'http://localhost/api/skills/' + pkg;
  const context = { params: Promise.resolve({ name: pkg }) };
  assert.equal((await usage(new NextRequest(endpoint), context)).status, 409);
  assert.equal((await uninstall(new NextRequest(endpoint, { method: 'DELETE' }), context)).status, 409);
  const installed = await resolveSkills({ includeContent: true });
  const selected = installed.find(s => s.name === pkg && s.isCloud)!;
  assert.ok(selected.targetId);
  const previewUrl = endpoint + '?targetId=' + encodeURIComponent(selected.targetId);
  const preview = await (await usage(new NextRequest(previewUrl), context)).json();
  assert.equal(preview.targetId, selected.targetId);
  const removed = await uninstall(new NextRequest(previewUrl, { method: 'DELETE' }), context);
  assert.equal(removed.status, 200);
  assert.ok(fs.existsSync(local));
  assert.ok((await query(parent)).agent?.availableSkills?.includes(pkg));
  assert.equal(getCloudSkill(pkg), null);
  assert.ok(!fs.existsSync(path.join(os.homedir(), '.zerone', 'skills', pkg)));
  assert.ok(!getAgentSkills(parent).some(s => s.skillName === cloud.settingKey));
  const params = { params: Promise.resolve({ name: pkg }) };
  const url = 'http://localhost/api/skills/' + pkg;
  const retry = await uninstall(new NextRequest(url + '?settingKey=' + encodeURIComponent(cloud.settingKey), {
    method: 'DELETE',
  }), params);
  assert.equal(retry.status, 404);
  assert.ok(fs.existsSync(local));
  const remaining = await usage(new NextRequest(url), params);
  const { agents, settingKey, targetId } = await remaining.json();
  assert.ok(agents.includes(parent));
  assert.equal(settingKey, pkg);
  const second = await uninstall(new NextRequest(url + '?targetId=' + encodeURIComponent(targetId), { method: 'DELETE' }), params);
  assert.equal(second.status, 200);
  assert.ok(!fs.existsSync(local));
  assert.ok(!getAgentSkills(parent).some(s => s.skillName === pkg));
});

test('cloud-first installation preserves manual and default choices when a local namesake appears', async () => {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  const pkg = 'cloud-first';
  const sdkName = 'cloud-first-expert';
  const ids = ['manual-on', 'manual-off', 'default-off'];
  saveAgentConfigs(ids.map(id => ({ id, config: { defaultSkills: id === 'manual-off' ? [pkg] : [] } })));
  for (const id of ids) setAgentActivationState(id, true);
  const install = (root: string, name: string) => {
    const dir = path.join(os.homedir(), root, 'skills', pkg);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Example\n---\nBody`, { flag: 'wx' });
  };
  install('.zerone', sdkName);
  upsertCloudSkill(pkg, 'v1', 'expert');
  const seeded = await addDefault(new NextRequest('http://localhost/api/agents/add-skill-default', {
    method: 'POST', body: JSON.stringify({ skillName: pkg }),
  }));
  assert.equal(seeded.status, 200);
  const key = getCloudSkill(pkg)!.settingKey;
  for (const id of ['manual-on', 'manual-off']) {
    const response = await toggle(new NextRequest('http://localhost/api/agents/' + id + '/skills', {
      method: 'POST', body: JSON.stringify({ skillName: key, enabled: id === 'manual-on' }),
    }), { params: Promise.resolve({ id }) });
    assert.equal(response.status, 200);
  }
  upsertCloudSkill(pkg, 'v2', 'expert');
  assert.equal(getCloudSkill(pkg)?.settingKey, key);
  install('.agents', pkg);
  for (const agentId of ids) {
    const options = (await resolveAgentStreamConfig({
      agentId, sessionId: agentId, prompt: 'continue', workingDirectory: process.env.ZERONE_DATA_DIR,
    }, new FileMemoryProvider(), () => {})).agentOptions;
    const prompt = await systemPrompt(options);
    assert.ok(prompt.includes('<name>' + pkg + '</name>'), agentId);
    assert.equal(prompt.includes('<name>' + sdkName + '</name>'), agentId === 'manual-on', agentId);
    const response = await menu(new NextRequest('http://localhost/api/skills?agent_id=' + agentId));
    const names = (await response.json()).skills.map((s: { name: string }) => s.name);
    assert.ok(names.includes(pkg));
    assert.equal(names.includes(sdkName), agentId === 'manual-on');
  }
  assert.notEqual(key, pkg);
});

test('old cloud metadata without a directory does not mask the local uninstall target', async () => {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  const name = 'orphan-package';
  const dir = path.join(os.homedir(), '.agents', 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Local\n---\nBody`, { flag: 'wx' });
  upsertCloudSkill(name, 'stale', 'expert');
  addAgentSkill('local-owner', name, true);
  const url = 'http://localhost/api/skills/' + name;
  const params = { params: Promise.resolve({ name }) };
  const response = await usage(new NextRequest(url), params);
  const { agents, settingKey } = await response.json();
  assert.deepEqual(agents, ['local-owner']);
  assert.equal(settingKey, name);
  const removed = await uninstall(new NextRequest(url, { method: 'DELETE' }), params);
  assert.equal(removed.status, 200);
  assert.ok(!fs.existsSync(dir));
  assert.deepEqual(getAgentSkills('local-owner'), []);
});
