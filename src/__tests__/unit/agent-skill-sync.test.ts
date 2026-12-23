import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { GET as menu } from '../../app/api/skills/route';
import { DELETE as uninstall } from '../../app/api/skills/[name]/route';
import { POST as toggle } from '../../app/api/agents/[id]/skills/route';
import { createAgent, type AgentOptions } from '@zerone-agent/agent-sdk';
import { resolveAgentStreamConfig } from '../../lib/agent-client/resolve-config';
import { addAgentSkill, getAgentSkills, saveAgentConfigs, setAgentSkillEnabled, upsertCloudSkill } from '../../lib/db';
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
  addAgentSkill('parent', 'expert-cloud', false);
  addAgentSkill('child', 'expert-cloud', false);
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

  setAgentSkillEnabled('parent', 'expert-cloud', true);
  assert.match(await systemPrompt(await query()), /<name>expert-local<\/name>/);
  setAgentSkillEnabled('parent', 'expert-cloud', false);
  // A stale alias from an earlier sync must not bypass the disabled installation.
  addAgentSkill('parent', 'expert-local', true);
  setAgentSkillEnabled('parent', 'fresh', false);
  setAgentSkillEnabled('parent', 'expert', false);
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
  addAgentSkill(agentId, pkg, true);
  const response = await menu(new NextRequest('http://localhost/api/skills?agent_id=collision'));
  assert.equal(response.status, 200);
  assert.equal(enabled(name), false);
  assert.equal(enabled(pkg), true);
  const settings = await resolveSkills({ agentId });
  assert.equal(settings.find(s => s.name === name)?.enabled, false);
  assert.equal(settings.find(s => s.name === pkg)?.enabled, true);
  assert.match(await systemPrompt(await query()), /<description>Cloud copy<\/description>/);
  assert.equal(enabled(name), false);
  assert.equal(enabled(pkg), true);

  const removed = await uninstall(new NextRequest('http://localhost/api/skills/' + pkg, {
    method: 'DELETE',
  }), { params: Promise.resolve({ name: pkg }) });
  assert.equal(removed.status, 200);
  assert.ok(fs.existsSync(path.join(local, 'SKILL.md')));
  assert.doesNotMatch(await systemPrompt(await query()), /<name>shared-name<\/name>/);
  assert.equal(enabled(name), false);
});
