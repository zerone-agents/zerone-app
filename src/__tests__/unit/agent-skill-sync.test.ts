import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAgent, type AgentOptions } from '@zerone-agent/agent-sdk';
import { resolveAgentStreamConfig } from '../../lib/agent-client/resolve-config';
import { getAgentSkills, saveAgentConfigs, setAgentSkillEnabled, upsertCloudSkill } from '../../lib/db';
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
  const cwd = process.env.ZERONE_DATA_DIR!;
  const install = (root: string, name: string) => {
    const dir = path.join(root, 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Test skill\n---\nBody`);
  };
  saveAgentConfigs([
    { id: 'parent', config: { allowedTools: ['*'], defaultSkills: ['expert'] }, subagents: ['child'] },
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
  const next = await query();
  assert.match(await systemPrompt(next), /<name>fresh<\/name>/);
  assert.ok(next.agent?.availableSkills?.includes('fresh'));
  assert.ok(next.agent?.availableSkills?.includes('expert'));
  assert.ok(!getAgentSkills('parent').some(s => s.skillName === 'local-only'));
  const child = next.subAgents?.child.capabilities?.skills?.map(s => s.name);
  assert.ok(child?.includes('fresh'));
  assert.ok(!child?.includes('expert'));
  assert.ok(child?.includes('local-only'));

  setAgentSkillEnabled('parent', 'fresh', false);
  setAgentSkillEnabled('parent', 'expert', false);
  install(path.join(os.homedir(), '.agents'), 'later');
  const again = await query();
  const prompt = await systemPrompt(again);
  assert.match(prompt, /<name>later<\/name>/);
  assert.doesNotMatch(prompt, /<name>(fresh|expert)<\/name>/);
  assert.ok(again.agent?.availableSkills?.includes('later'));
  assert.ok(!again.agent?.availableSkills?.includes('fresh'));
  assert.ok(!again.agent?.availableSkills?.includes('expert'));
  assert.ok(again.subAgents?.child.availableSkills?.includes('fresh'));
});
