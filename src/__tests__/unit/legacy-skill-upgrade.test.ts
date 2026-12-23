import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { createAgent } from '@zerone-agent/agent-sdk';
import { GET, DELETE } from '../../app/api/skills/[name]/route';
import { GET as list } from '../../app/api/skills/route';
import { resolveAgentStreamConfig } from '../../lib/agent-client/resolve-config';
import { addAgentSkill, closeDb, getAgentSkills, getCloudSkill, getDb, saveAgentConfigs, setAgentSkillEnabled } from '../../lib/db';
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
  const before = await prompt(pkg.agentId);
  assert.ok(before.includes('<name>' + pkg.sdkName + '</name>'));
  const settings = getAgentSkills(pkg.agentId);
  const changes = () => getDb().prepare('SELECT total_changes()').pluck().get();
  const count = changes();
  const result = await pkg.usage();
  assert.deepEqual(result.agents, [pkg.agentId]);
  assert.equal(changes(), count);
  assert.equal(getCloudSkill(name)?.settingKey, name);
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
