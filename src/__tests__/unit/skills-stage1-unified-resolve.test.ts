import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { createAgent, resolveAgent, SkillRegistry, type AgentDefinition, type SkillDefinition } from '@zerone-agent/agent-sdk';
import { GET as skillMenu } from '../../app/api/skills/route';
import { GET as installedRoute } from '../../app/api/skills/installed/route';
import { POST as checkInstalledBatch } from '../../app/api/skills/check-installed/route';
import { GET as uninstallPreview, DELETE as uninstallSkill } from '../../app/api/skills/[name]/route';
import { POST as installCloud } from '../../app/api/skills/install-cloud/route';
import { GET as agentSkillsGet, POST as agentSkillsToggle } from '../../app/api/agents/[id]/skills/route';
import { GET as skillsCountGet } from '../../app/api/agents/skills-count/route';
import { resolveAgentStreamConfig } from '../../lib/agent-client/resolve-config';
import { bindSkills } from '../../lib/agent-client/skill-adapter';
import { FileMemoryProvider } from '../../lib/memory/file-provider';
import { resolveInstalledCloudSkills, resolveSkillSnapshot, selectCommands } from '../../lib/skill-resolver';
import { ensureDeploymentBinding } from '../../lib/db/deployment-binding';
import { isSkillUninstallPreview } from '../../lib/skill-uninstall';
import { setSkillTrashHandlerForTests } from '../../lib/skill-trash';
import {
  addAgentSkill,
  closeDb,
  getDb,
  saveAgentConfigs,
  upsertCloudSkill,
} from '../../lib/db';

function writeSkill(root: string, folder: string, name: string, extraFrontmatter = '', body = 'Body') {
  const dir = path.join(root, folder);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  const frontmatter = [`name: ${name}`, `description: ${name} description`, extraFrontmatter]
    .filter(Boolean)
    .join('\n');
  fs.writeFileSync(file, `---\n${frontmatter}\n---\n${body}`);
  return file;
}

async function archiveSkill(entries: Array<{ folder?: string; name: string; aliases?: string[] }>) {
  const zip = new JSZip();
  for (const entry of entries) {
    const aliasBlock = entry.aliases?.length
      ? `aliases:\n${entry.aliases.map(alias => `  - ${alias}`).join('\n')}`
      : '';
    const frontmatter = [`name: ${entry.name}`, `description: ${entry.name} desc`, aliasBlock]
      .filter(Boolean)
      .join('\n');
    zip.file(
      `skills/${entry.folder ?? entry.name}/SKILL.md`,
      `---\n${frontmatter}\n---\nBody`,
    );
  }
  return zip.generateAsync({ type: 'arraybuffer' });
}

async function sdkInitPrompt(agentId: string | undefined, cwd: string) {
  const { agentOptions } = await resolveAgentStreamConfig({
    agentId,
    sessionId: `sess-${agentId ?? 'anon'}-${path.basename(cwd)}`,
    prompt: 'continue',
    workingDirectory: cwd,
  }, new FileMemoryProvider(), () => {});
  const agent = createAgent({
    agent: agentOptions.agent,
    subAgents: agentOptions.subAgents,
    cwd: agentOptions.cwd,
    settingSources: agentOptions.settingSources,
    autoDiscoverSkills: agentOptions.autoDiscoverSkills,
    extraUserSkillDirs: agentOptions.extraUserSkillDirs,
    persistSession: false,
    enableFileRevert: false,
    apiKey: 'test',
    baseURL: 'http://127.0.0.1:1',
  });
  try {
    for await (const event of agent.query('continue')) {
      if (event.type === 'system' && event.subtype === 'init') {
        return { systemPrompt: event.system_prompt ?? '', agentOptions };
      }
    }
    assert.fail('Expected SDK init event');
  } finally {
    await agent.close();
  }
}

function resetSkillWorkspace() {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  for (const dir of [
    path.join(os.homedir(), '.agents', 'skills'),
    path.join(os.homedir(), '.zerone', 'skills'),
  ]) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = getDb();
  for (const table of [
    'agent_skills',
    'cloud_skills',
    'cloud_skill_uninstalls',
    'uninstalled_skill_disables',
    'uninstalled_skill_choices',
    'uninstalled_pending_skill_disables',
    'pending_skill_disables',
    'legacy_skill_resets',
    'legacy_installation_declarations',
    'agent_configs',
  ]) {
    db.exec(`DELETE FROM ${table}`);
  }
}

test('stage 1: same-session turn-2 discovery, main/subagent parity, and project directory isolation', async () => {
  resetSkillWorkspace();
  const mainId = 's1-main';
  const subId = 's1-sub';
  saveAgentConfigs([
    { id: mainId, config: { defaultSkills: [], allowedTools: ['*'] }, subagents: [subId] },
    { id: subId, config: { defaultSkills: [], allowedTools: ['*'] } },
  ]);

  const cwdA = fs.mkdtempSync(path.join(os.tmpdir(), 's1-cwd-a-'));
  const cwdB = fs.mkdtempSync(path.join(os.tmpdir(), 's1-cwd-b-'));
  try {
    // Turn 1: no user/project skills exist yet.
    const turn1 = await sdkInitPrompt(mainId, cwdA);
    assert.ok(!turn1.systemPrompt.includes('<name>fresh-user</name>'));
    assert.ok(!turn1.systemPrompt.includes('<name>proj-only</name>'));

    // Copy a new ordinary skill + a project skill in cwdA without opening settings.
    writeSkill(path.join(os.homedir(), '.agents', 'skills'), 'fresh-user', 'fresh-user');
    writeSkill(path.join(cwdA, '.agents', 'skills'), 'proj-only', 'proj-only');

    // Turn 2 in cwdA: main, subagent, menu, settings, and counts all agree.
    const turn2A = await sdkInitPrompt(mainId, cwdA);
    assert.ok(turn2A.systemPrompt.includes('<name>fresh-user</name>'));
    assert.ok(turn2A.systemPrompt.includes('<name>proj-only</name>'));
    const subSkillNames = turn2A.agentOptions.subAgents?.[subId]?.capabilities?.skills?.map(s => s.name) ?? [];
    assert.ok(subSkillNames.includes('fresh-user'));
    assert.ok(subSkillNames.includes('proj-only'));

    const menuA = await (await skillMenu(new NextRequest(`http://localhost/api/skills?agent_id=${mainId}&cwd=${encodeURIComponent(cwdA)}`))).json();
    const menuANames = menuA.skills.map((s: { name: string }) => s.name);
    assert.ok(menuANames.includes('fresh-user'));
    assert.ok(menuANames.includes('proj-only'));

    // Project skill from cwdA never leaks into cwdB, settings, or counts.
    const turn2B = await sdkInitPrompt(mainId, cwdB);
    assert.ok(turn2B.systemPrompt.includes('<name>fresh-user</name>'));
    assert.ok(!turn2B.systemPrompt.includes('<name>proj-only</name>'));
    const menuB = await (await skillMenu(new NextRequest(`http://localhost/api/skills?agent_id=${mainId}&cwd=${encodeURIComponent(cwdB)}`))).json();
    assert.ok(!menuB.skills.some((s: { name: string }) => s.name === 'proj-only'));

    const settingsSnap = await resolveSkillSnapshot({ cwd: cwdA, agentIds: [mainId], purpose: 'settings' });
    const settingsView = await settingsSnap.viewFor(mainId);
    assert.ok(settingsView.skills.some(s => s.name === 'fresh-user'));
    assert.ok(!settingsView.skills.some(s => s.name === 'proj-only'));

    const countsSnap = await resolveSkillSnapshot({ cwd: cwdA, agentIds: [mainId, subId], purpose: 'counts' });
    assert.deepEqual(countsSnap.counts[mainId], ['fresh-user']);
    assert.deepEqual(countsSnap.counts[subId], ['fresh-user']);
  } finally {
    fs.rmSync(cwdA, { recursive: true, force: true });
    fs.rmSync(cwdB, { recursive: true, force: true });
  }
});

test('stage 1: PR #288 same-name command lifecycle table (finance expert + local /summary + project)', async t => {
  resetSkillWorkspace();
  const mainId = 's1-fin-main';
  const subId = 's1-fin-sub';
  saveAgentConfigs([
    { id: mainId, config: { defaultSkills: ['finance'], allowedTools: ['*'] }, subagents: [subId] },
    { id: subId, config: { defaultSkills: ['finance'], allowedTools: ['*'] } },
  ]);

  // Install local ordinary /summary (default enabled) and cloud expert `finance` declaring /summary.
  writeSkill(path.join(os.homedir(), '.agents', 'skills'), 'summary', 'summary', '', 'Local summary');
  const v1Zip = await archiveSkill([{ folder: 'summary', name: 'summary' }]);
  const v2Zip = await archiveSkill([{ folder: 'summary', name: 'summary' }]);
  let activeZip = v1Zip;
  t.mock.method(globalThis, 'fetch', async () => new Response(activeZip));
  assert.equal((await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST',
    body: JSON.stringify({ name: 'finance', url: 'https://example.test/finance.zip', type: 'expert', fileHash: 'v1' }),
  }))).status, 200);

  // Main manually disables `finance`; subagent follows default.
  const mainSettings = await (await agentSkillsGet(
    new NextRequest(`http://localhost/api/agents/${mainId}/skills`),
    { params: Promise.resolve({ id: mainId }) },
  )).json();
  const financeKey = mainSettings.skills.find((s: { name: string; isCloud: boolean }) => s.isCloud && s.name === 'finance').settingKey;
  assert.equal((await agentSkillsToggle(new NextRequest(`http://localhost/api/agents/${mainId}/skills`, {
    method: 'POST',
    body: JSON.stringify({ skillName: financeKey, enabled: false, expected: null }),
  }), { params: Promise.resolve({ id: mainId }) })).status, 200);

  const emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 's1-fin-empty-'));
  const projCwd = fs.mkdtempSync(path.join(os.tmpdir(), 's1-fin-proj-'));
  writeSkill(path.join(projCwd, '.agents', 'skills'), 'summary', 'summary', '', 'Project summary');
  try {
    const querySources = async (cwd: string) => {
      const snap = await resolveSkillSnapshot({ cwd, agentIds: [mainId, subId], purpose: 'query' });
      const mainSkill = snap.resolveAgent(mainId).rows.find(r => r.name === 'summary' && r.effective);
      const subSkill = snap.resolveAgent(subId).rows.find(r => r.name === 'summary' && r.effective);
      return {
        main: mainSkill ? (mainSkill.isCloud ? 'expert' : mainSkill.source) : 'disabled',
        sub: subSkill ? (subSkill.isCloud ? 'expert' : subSkill.source) : 'disabled',
      };
    };

    // Row 1a: Initial — main disabled (no fallback to local), subagent uses expert.
    assert.deepEqual(await querySources(emptyCwd), { main: 'disabled', sub: 'expert' });
    const initMain = await sdkInitPrompt(mainId, emptyCwd);
    assert.ok(!initMain.systemPrompt.includes('<name>summary</name>'));
    assert.deepEqual(initMain.agentOptions.subAgents?.[subId]?.capabilities?.skills?.map(s => s.name), ['summary']);

    // Row 1b: Upgrade v1 -> v2 — main still disabled, subagent uses expert.
    activeZip = v2Zip;
    assert.equal((await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST',
      body: JSON.stringify({ name: 'finance', url: 'https://example.test/finance.zip', type: 'expert', fileHash: 'v2' }),
    }))).status, 200);
    assert.deepEqual(await querySources(emptyCwd), { main: 'disabled', sub: 'expert' });

    // Row 2: Enter project with /summary — both get project version.
    assert.deepEqual(await querySources(projCwd), { main: 'project', sub: 'project' });

    // Row 3: Leave project — main disabled, subagent uses expert.
    assert.deepEqual(await querySources(emptyCwd), { main: 'disabled', sub: 'expert' });

    // Row 4: Expert temporarily unreadable — unavailable for both (no fallback to local!).
    const financeRoot = getDb().prepare(
      "SELECT root_path FROM cloud_skill_versions WHERE version_id = (SELECT active_version_id FROM cloud_skills WHERE skill_name = 'finance')",
    ).pluck().get() as string;
    const cloudSkillFile = path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages', financeRoot, 'finance', 'skills', 'summary', 'SKILL.md');
    const originalCloudSkill = fs.readFileSync(cloudSkillFile);
    fs.writeFileSync(cloudSkillFile, '---\nname: [\n---\n');
    assert.deepEqual(await querySources(emptyCwd), { main: 'disabled', sub: 'disabled' });
    fs.writeFileSync(cloudSkillFile, originalCloudSkill);

    // Row 5: Explicitly uninstall expert — both fall back to local version.
    const preview = await (await uninstallPreview(
      new NextRequest('http://localhost/api/skills/finance'),
      { params: Promise.resolve({ name: 'finance' }) },
    )).json();
    assert.equal((await uninstallSkill(
      new NextRequest(`http://localhost/api/skills/finance?targetId=${encodeURIComponent(preview.targetId)}`, { method: 'DELETE' }),
      { params: Promise.resolve({ name: 'finance' }) },
    )).status, 200);
    assert.deepEqual(await querySources(emptyCwd), { main: 'global', sub: 'global' });

    // Row 6: Restore expert without changing main's preference — main disabled, subagent uses expert.
    assert.equal((await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST',
      body: JSON.stringify({ name: 'finance', url: 'https://example.test/finance.zip', type: 'expert', fileHash: 'v2', restoreAgentId: subId }),
    }))).status, 200);
    assert.deepEqual(await querySources(emptyCwd), { main: 'disabled', sub: 'expert' });
  } finally {
    fs.rmSync(emptyCwd, { recursive: true, force: true });
    fs.rmSync(projCwd, { recursive: true, force: true });
  }
});

test('stage 1: unbound expert manual enable respects allowedTools and SDK resolveAgent enforces empty/alias isolation', async () => {
  resetSkillWorkspace();
  const allowedAgent = 's1-unbound-allowed';
  const restrictedAgent = 's1-unbound-restricted';
  saveAgentConfigs([
    { id: allowedAgent, config: { defaultSkills: [], allowedTools: ['Read', 'Skill'] } },
    { id: restrictedAgent, config: { defaultSkills: [], allowedTools: ['Read'] } },
  ]);
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), 'expert-pkg', 'expert-cmd', 'aliases:\n  - exp-alias');
  upsertCloudSkill('expert-pkg', 'h1', 'expert');

  const key = (await resolveSkillSnapshot({ agentIds: [allowedAgent], purpose: 'settings' }))
    .resolveAgent(allowedAgent).rows.find(r => r.isCloud)!.settingKey;

  // Manually enable unbound expert for both agents.
  for (const id of [allowedAgent, restrictedAgent]) {
    assert.equal((await agentSkillsToggle(new NextRequest(`http://localhost/api/agents/${id}/skills`, {
      method: 'POST',
      body: JSON.stringify({ skillName: key, enabled: true, expected: null }),
    }), { params: Promise.resolve({ id }) })).status, 200);
  }

  const snap = await resolveSkillSnapshot({ agentIds: [allowedAgent, restrictedAgent], purpose: 'settings' });
  const allowedRow = (await snap.viewFor(allowedAgent)).skills.find(s => s.settingKey === key)!;
  const restrictedRow = (await snap.viewFor(restrictedAgent)).skills.find(s => s.settingKey === key)!;
  assert.equal(allowedRow.enabled, true);
  assert.equal(allowedRow.effective, true);
  assert.equal(allowedRow.preferenceSource, 'explicit');
  assert.equal(restrictedRow.enabled, true);
  assert.equal(restrictedRow.effective, false);
  assert.equal(restrictedRow.reason, 'restricted');

  // Direct SDK resolveAgent verification: empty capabilities.skills prevents by-name & by-alias execution.
  const registry = new SkillRegistry();
  const sampleSkill: SkillDefinition = {
    name: 'sample',
    description: 'Example',
    aliases: ['sample-alias'],
    getPrompt: async () => [{ type: 'text', text: 'Example' }],
  };
  registry.register(sampleSkill, 'user');

  const runtime = { cwd: process.cwd(), toolServices: {} } as Parameters<typeof resolveAgent>[0];
  for (const spawn of [undefined, { mode: 'General' as const }]) {
    const emptyDef: AgentDefinition = { description: 'Empty', prompt: '', capabilities: { allowedTools: ['Read'] } };
    bindSkills(emptyDef, [sampleSkill]);
    assert.deepEqual(emptyDef.capabilities?.skills, []);
    const emptyResolved = resolveAgent(runtime, emptyDef.capabilities ?? {}, emptyDef, { skillRegistry: registry, spawn });
    assert.deepEqual(emptyResolved.skills, []);
    assert.equal(emptyResolved.skillRegistry.get('sample'), undefined);
    assert.equal(emptyResolved.skillRegistry.get('sample-alias'), undefined);
  }

  // Same-rank conflict fails closed; formal name beats alias; ambiguous alias disabled without breaking formal name.
  const mk = (name: string, loc: string, aliases?: string[], rank = 1) => ({
    skill: { name, description: name, location: loc, aliases, getPrompt: async () => [] } as SkillDefinition,
    source: 'global' as const,
    key: name,
    rank,
  });
  const { definitions, conflicts } = selectCommands([
    mk('dup', '/a/dup/SKILL.md', ['shared-alias']),
    mk('dup', '/b/dup/SKILL.md'),
    mk('formal', '/a/formal/SKILL.md', ['ambig', 'unique-alias']),
    mk('other', '/a/other/SKILL.md', ['formal', 'ambig']),
  ]);
  assert.equal(conflicts.has('dup'), true);
  const selected = [...definitions.values()];
  assert.ok(!selected.some(s => s.name === 'dup'));
  const formalDef = selected.find(s => s.name === 'formal')!;
  const otherDef = selected.find(s => s.name === 'other')!;
  assert.deepEqual(formalDef.aliases, ['unique-alias']);
  assert.deepEqual(otherDef.aliases, []);

  const scopedDef: AgentDefinition = { description: 'Scoped', prompt: '' };
  bindSkills(scopedDef, selected);
  const resolved = resolveAgent(runtime, scopedDef.capabilities ?? {}, scopedDef, { skillRegistry: registry });
  assert.ok(resolved.skillRegistry.get('formal'));
  assert.ok(resolved.skillRegistry.get('unique-alias'));
  assert.equal(resolved.skillRegistry.get('ambig'), undefined);
  assert.equal(resolved.skillRegistry.get('dup'), undefined);
  assert.equal(resolved.skillRegistry.get('shared-alias'), undefined);
});

test('stage 1: all read paths perform strictly 0 SQLite writes (including first read of a legacy package)', async () => {
  resetSkillWorkspace();
  const agentId = 's1-readonly-agent';
  const name = 'legacy-readonly-pkg';
  const first = name + '-first';
  const second = name + '-second';
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/one', first);
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/two', second);
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  saveAgentConfigs([{ id: agentId, config: { defaultSkills: [name] } }]);
  addAgentSkill(agentId, first, false);

  const db = getDb();
  const skillTables = [
    'agent_skills',
    'cloud_skills',
    'cloud_skill_uninstalls',
    'uninstalled_skill_disables',
    'uninstalled_skill_choices',
    'uninstalled_pending_skill_disables',
    'pending_skill_disables',
    'legacy_skill_resets',
    'legacy_installation_declarations',
  ];
  const triggers: string[] = [];
  for (const table of skillTables) {
    for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
      const trigger = `s1_guard_${op}_${table}`;
      triggers.push(trigger);
      db.exec(`CREATE TEMP TRIGGER ${trigger} BEFORE ${op} ON ${table}
        BEGIN SELECT RAISE(ABORT, 'Unexpected skill table write on read: ${op} ${table}'); END`);
    }
  }
  const totalChanges = () => Number(db.prepare('SELECT total_changes()').pluck().get());
  const before = totalChanges();
  try {
    // Every single read purpose & route on a brand-new never-scanned legacy package:
    const q = await resolveSkillSnapshot({ cwd: process.env.ZERONE_DATA_DIR, agentIds: [agentId], purpose: 'query' });
    assert.equal(q.resolveAgent(agentId).rows.find(r => r.isCloud)?.enabled, false);
    assert.equal(q.resolveAgent(agentId).rows.find(r => r.isCloud)?.preferenceSource, 'legacy');

    await resolveSkillSnapshot({ agentIds: [agentId], purpose: 'settings' });
    await resolveSkillSnapshot({ agentIds: [agentId], purpose: 'counts' });
    await resolveSkillSnapshot({ cwd: process.env.ZERONE_DATA_DIR, agentIds: [agentId], purpose: 'menu' });
    await resolveSkillSnapshot({ purpose: 'uninstall-preview' });
    await resolveInstalledCloudSkills();

    assert.equal((await skillMenu(new NextRequest(`http://localhost/api/skills?agent_id=${agentId}`))).status, 200);
    assert.equal((await skillMenu(new NextRequest('http://localhost/api/skills?scope=global'))).status, 200);
    assert.equal((await agentSkillsGet(
      new NextRequest(`http://localhost/api/agents/${agentId}/skills`),
      { params: Promise.resolve({ id: agentId }) },
    )).status, 200);
    assert.equal((await skillsCountGet(new NextRequest(`http://localhost/api/agents/skills-count?agentIds=${agentId}`))).status, 200);
    assert.equal((await uninstallPreview(
      new NextRequest(`http://localhost/api/skills/${name}`),
      { params: Promise.resolve({ name }) },
    )).status, 200);
    assert.equal((await installedRoute()).status, 200);
    assert.equal((await checkInstalledBatch(new NextRequest('http://localhost/api/skills/check-installed', {
      method: 'POST',
      body: JSON.stringify({ names: [name] }),
    }))).status, 200);

    // Every single read above wrote 0 rows to SQLite.
    assert.equal(totalChanges(), before);
  } finally {
    for (const trigger of triggers) db.exec(`DROP TRIGGER ${trigger}`);
  }
});

test('stage 1: read-only observation keeps opt-outs across file move before any write, then flushes on uninstall', async t => {
  // Note: Per design boundary (physical lower bound of strictly 0-write reads),
  // a pure read followed immediately by process restart (with zero writes) before
  // moving the file away has no persisted declaration ownership evidence.
  resetSkillWorkspace();
  const name = 's1-obs-no-toggle';
  const first = name + '-first';
  const second = name + '-second';
  const file = writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/one', first);
  const original = fs.readFileSync(file);
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/two', second);
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  const [kept, control] = ['kept-' + name, 'control-' + name];
  saveAgentConfigs([kept, control].map(id => ({ id, config: { defaultSkills: [name] } })));
  addAgentSkill(kept, first, false);

  // Break `first` and uninstall local copy -> pending_skill_disables stores (first, T1, kept).
  fs.writeFileSync(file, '---\nname: ' + first + '\n---\nBody');
  const copy = writeSkill(path.join(os.homedir(), '.agents', 'skills'), first, first);
  const localTarget = (await (await resolveSkillSnapshot({ purpose: 'settings' })).viewFor(undefined, { includeContent: true }))
    .skills.find(s => s.filePath === copy)!.targetId!;
  assert.equal((await uninstallSkill(
    new NextRequest(`http://localhost/api/skills/${first}?targetId=${encodeURIComponent(localTarget)}`, { method: 'DELETE' }),
    { params: Promise.resolve({ name: first }) },
  )).status, 200);

  // Repair `first` in-place, run ONLY read paths (0 SQLite writes), then move `first` away.
  fs.writeFileSync(file, original);
  const changesBefore = Number(getDb().prepare('SELECT total_changes()').pluck().get());
  const read1 = await resolveSkillSnapshot({ agentIds: [kept], purpose: 'query' });
  assert.equal(read1.resolveAgent(kept).rows.find(r => r.isCloud)?.enabled, false);
  fs.renameSync(file, file + '.away');
  const read2 = await resolveSkillSnapshot({ agentIds: [kept], purpose: 'query' });
  assert.equal(read2.resolveAgent(kept).rows.find(r => r.isCloud)?.enabled, false);
  assert.equal(Number(getDb().prepare('SELECT total_changes()').pluck().get()), changesBefore);

  // Uninstall cloud package (without any prior toggle) -> flushes observation and preserves opt-out on restore.
  const preview = await (await uninstallPreview(
    new NextRequest(`http://localhost/api/skills/${name}`),
    { params: Promise.resolve({ name }) },
  )).json();
  assert.equal((await uninstallSkill(
    new NextRequest(`http://localhost/api/skills/${name}?targetId=${encodeURIComponent(preview.targetId)}`, { method: 'DELETE' }),
    { params: Promise.resolve({ name }) },
  )).status, 200);
  const v2Zip = await archiveSkill([{ folder: 'one', name: first }, { folder: 'two', name: second }]);
  t.mock.method(globalThis, 'fetch', async () => new Response(v2Zip));
  assert.equal((await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST',
    body: JSON.stringify({ name, url: 'https://example.test/v2.zip', type: 'expert', fileHash: 'v2', restoreAgentId: control }),
  }))).status, 200);
  closeDb();
  const after = await resolveSkillSnapshot({ agentIds: [kept, control], purpose: 'query' });
  assert.equal(after.resolveAgent(kept).rows.find(r => r.isCloud)?.enabled, false);
  assert.equal(after.resolveAgent(control).rows.find(r => r.isCloud)?.enabled, true);
});

test('stage 1 regression: installing an unrelated cloud package flushes observed legacy declarations before restart', async t => {
  resetSkillWorkspace();
  const name = 's1-obs-install-unrelated-a';
  const first = name + '-first';
  const second = name + '-second';
  const file = writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/one', first);
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/two', second);
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  const kept = 'kept-' + name;
  saveAgentConfigs([{ id: kept, config: { defaultSkills: [name] } }]);
  addAgentSkill(kept, first, false);

  const observed = await resolveSkillSnapshot({ agentIds: [kept], purpose: 'query' });
  assert.equal(observed.resolveAgent(kept).rows.find(row => row.isCloud)?.enabled, false);

  const unrelated = 's1-obs-install-unrelated-b';
  const unrelatedZip = await archiveSkill([{ folder: 'one', name: unrelated + '-cmd' }]);
  t.mock.method(globalThis, 'fetch', async () => new Response(unrelatedZip));
  assert.equal((await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST',
    body: JSON.stringify({ name: unrelated, url: 'https://example.test/b.zip', type: 'expert', fileHash: 'b-v1' }),
  }))).status, 200);
  assert.equal(
    Number(getDb().prepare('SELECT COUNT(*) FROM legacy_installation_declarations WHERE skill_name = ?').pluck().get(first)),
    1,
  );

  fs.renameSync(file, file + '.away');
  closeDb();
  const after = await resolveSkillSnapshot({ agentIds: [kept], purpose: 'query' });
  const row = after.resolveAgent(kept).rows.find(item => item.isCloud);
  assert.equal(row?.enabled, false);
  assert.equal(row?.effective, false);
});

test('stage 1 regression: uninstalling another cloud package flushes observed legacy declarations before restart', async () => {
  resetSkillWorkspace();
  const name = 's1-obs-uninstall-other-a';
  const first = name + '-first';
  const second = name + '-second';
  const file = writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/one', first);
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/two', second);
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  const kept = 'kept-' + name;
  saveAgentConfigs([{ id: kept, config: { defaultSkills: [name] } }]);
  addAgentSkill(kept, first, false);

  const observed = await resolveSkillSnapshot({ agentIds: [kept], purpose: 'query' });
  assert.equal(observed.resolveAgent(kept).rows.find(row => row.isCloud)?.enabled, false);

  const other = 's1-obs-uninstall-other-c';
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), other, other + '-cmd');
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(other);
  const preview = await (await uninstallPreview(
    new NextRequest(`http://localhost/api/skills/${other}`),
    { params: Promise.resolve({ name: other }) },
  )).json();
  assert.equal((await uninstallSkill(
    new NextRequest(`http://localhost/api/skills/${other}?targetId=${encodeURIComponent(preview.targetId)}`, { method: 'DELETE' }),
    { params: Promise.resolve({ name: other }) },
  )).status, 200);
  assert.equal(
    Number(getDb().prepare('SELECT COUNT(*) FROM legacy_installation_declarations WHERE skill_name = ?').pluck().get(first)),
    1,
  );

  fs.renameSync(file, file + '.away');
  closeDb();
  const after = await resolveSkillSnapshot({ agentIds: [kept], purpose: 'query' });
  const row = after.resolveAgent(kept).rows.find(item => item.isCloud);
  assert.equal(row?.enabled, false);
  assert.equal(row?.effective, false);
});

test('stage 1: 5 agents x 20 shared defaults + 80 ordinary skills scan once per operation and 0 extra SDK skill reads', async () => {
  resetSkillWorkspace();
  const zeroneDir = path.join(os.homedir(), '.zerone', 'skills');
  const globalDir = path.join(os.homedir(), '.agents', 'skills');
  const sharedDefaults: string[] = [];
  for (let i = 1; i <= 20; i++) {
    const pkg = `shared-expert-${String(i).padStart(2, '0')}`;
    sharedDefaults.push(pkg);
    writeSkill(zeroneDir, pkg, `${pkg}-cmd`);
    upsertCloudSkill(pkg, `hash-${i}`, 'expert');
  }
  for (let i = 1; i <= 80; i++) {
    const local = `ordinary-skill-${String(i).padStart(2, '0')}`;
    writeSkill(globalDir, local, local);
  }
  const agents = ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5'];
  saveAgentConfigs(agents.map((id, idx) => ({
    id,
    config: { defaultSkills: sharedDefaults, allowedTools: ['*'] },
    ...(idx === 0 ? { subagents: agents.slice(1) } : {}),
  })));

  // Prepare user + project AGENTS.md to verify SDK preserves both while doing 0 skill dir reads.
  const projectCwd = fs.mkdtempSync(path.join(os.tmpdir(), 's1-bench-cwd-'));
  const userAgentsMd = path.join(os.homedir(), '.agents', 'AGENTS.md');
  fs.writeFileSync(userAgentsMd, 'STAGE1_USER_AGENTS_MD');
  fs.writeFileSync(path.join(projectCwd, 'AGENTS.md'), 'STAGE1_PROJECT_AGENTS_MD');

  const countRootScans = async <T>(fn: () => Promise<T>) => {
    let zeroneRootReads = 0;
    let globalRootReads = 0;
    let anySkillDirReads = 0;
    const origAsync = fs.promises.readdir;
    const origSync = fs.readdirSync;
    const record = (p: fs.PathLike) => {
      const resolved = path.resolve(String(p));
      if (resolved === path.resolve(zeroneDir)) zeroneRootReads++;
      if (resolved === path.resolve(globalDir)) globalRootReads++;
      if (resolved.includes(path.sep + 'skills')) anySkillDirReads++;
    };
    fs.promises.readdir = (async function (p: fs.PathLike, ...rest: unknown[]) {
      record(p);
      return (origAsync as (...args: unknown[]) => Promise<unknown>)(p, ...rest);
    }) as typeof fs.promises.readdir;
    fs.readdirSync = (function (p: fs.PathLike, ...rest: unknown[]) {
      record(p);
      return (origSync as (...args: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.readdirSync;
    try {
      const result = await fn();
      return { result, zeroneRootReads, globalRootReads, anySkillDirReads };
    } finally {
      fs.promises.readdir = origAsync;
      fs.readdirSync = origSync;
    }
  };

  try {
    // 1) Batch skills-count for all 5 agents scans each root directory exactly ONCE (not 5x).
    const countCheck = await countRootScans(async () => {
      const res = await skillsCountGet(
        new NextRequest(`http://localhost/api/agents/skills-count?agentIds=${agents.join(',')}`),
      );
      assert.equal(res.status, 200);
      return res.json() as Promise<{ skills: Record<string, string[]> }>;
    });
    assert.equal(countCheck.zeroneRootReads, 1);
    assert.equal(countCheck.globalRootReads, 1);
    for (const id of agents) assert.equal(countCheck.result.skills[id].length, 100);

    // 2) Batch check-installed for 20 shared defaults scans ~/.zerone/skills ONCE (not 5x20=100).
    const batchCheck = await countRootScans(async () => {
      const res = await checkInstalledBatch(new NextRequest('http://localhost/api/skills/check-installed', {
        method: 'POST',
        body: JSON.stringify({ names: sharedDefaults }),
      }));
      assert.equal(res.status, 200);
      return res.json() as Promise<{ skills: Array<{ name: string; installed: boolean }> }>;
    });
    assert.equal(batchCheck.zeroneRootReads, 1);
    assert.ok(batchCheck.globalRootReads <= 1);
    assert.equal(batchCheck.result.skills.length, 20);
    assert.ok(batchCheck.result.skills.every(s => s.installed));

    // 3) Query config resolution for main + 4 subagents scans each root ONCE.
    const configCheck = await countRootScans(() => resolveAgentStreamConfig({
      agentId: agents[0],
      sessionId: 's1-bench-session',
      prompt: 'hi',
      workingDirectory: projectCwd,
    }, new FileMemoryProvider(), () => {}));
    assert.equal(configCheck.zeroneRootReads, 1);
    assert.equal(configCheck.globalRootReads, 1);
    assert.equal(configCheck.result.agentOptions.agent?.capabilities?.skills?.length, 100);
    for (const subId of agents.slice(1)) {
      assert.equal(configCheck.result.agentOptions.subAgents?.[subId]?.capabilities?.skills?.length, 100);
    }

    // 4) SDK createAgent + query does 0 extra skill dir reads while retaining user + project AGENTS.md!
    const sdkCheck = await countRootScans(async () => {
      const opts = configCheck.result.agentOptions;
      const agent = createAgent({
        agent: opts.agent,
        subAgents: opts.subAgents,
        cwd: opts.cwd,
        settingSources: opts.settingSources,
        autoDiscoverSkills: opts.autoDiscoverSkills,
        extraUserSkillDirs: opts.extraUserSkillDirs,
        persistSession: false,
        enableFileRevert: false,
        apiKey: 'test',
        baseURL: 'http://127.0.0.1:1',
      });
      try {
        for await (const event of agent.query('hi')) {
          if (event.type === 'system' && event.subtype === 'init') {
            return event.system_prompt ?? '';
          }
        }
        assert.fail('Expected SDK init');
      } finally {
        await agent.close();
      }
    });
    assert.equal(sdkCheck.anySkillDirReads, 0);
    assert.ok(sdkCheck.result.includes('STAGE1_USER_AGENTS_MD'));
    assert.ok(sdkCheck.result.includes('STAGE1_PROJECT_AGENTS_MD'));
  } finally {
    fs.rmSync(userAgentsMd, { force: true });
    fs.rmSync(projectCwd, { recursive: true, force: true });
  }
});

test('stage 1 regression: failed uninstall rollback retains observed legacy declarations and keeps expert disabled', async () => {
  resetSkillWorkspace();
  const name = 's1-repro-del-rollback';
  const first = name + '-first';
  const second = name + '-second';
  const file1 = writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/one', first);
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/two', second);
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  saveAgentConfigs([{ id: 'a-del', config: { defaultSkills: [name] } }]);
  addAgentSkill('a-del', first, false);

  // Pure read observes (T1, first) in WeakMap without writing to SQLite.
  assert.equal((await resolveSkillSnapshot({ agentIds: ['a-del'], purpose: 'query' })).resolveAgent('a-del').rows.find(r => r.isCloud)?.enabled, false);
  fs.renameSync(file1, file1 + '.away');
  assert.equal((await resolveSkillSnapshot({ agentIds: ['a-del'], purpose: 'query' })).resolveAgent('a-del').rows.find(r => r.isCloud)?.enabled, false);

  const preview = await (await uninstallPreview(
    new NextRequest(`http://localhost/api/skills/${name}`),
    { params: Promise.resolve({ name }) },
  )).json();
  assert.equal(isSkillUninstallPreview(preview), true);
  assert.deepEqual(preview.declarations, [second]);
  const previousTrash = setSkillTrashHandlerForTests(async () => {
    throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
  });
  try {
    const res = await uninstallSkill(
      new NextRequest(`http://localhost/api/skills/${name}?targetId=${encodeURIComponent(preview.targetId)}`, { method: 'DELETE' }),
      { params: Promise.resolve({ name }) },
    );
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, 'TRASH_FAILED');
    // Trash failed before the DB transaction: original target still exists.
    assert.equal(fs.existsSync(preview.directory), true);
  } finally {
    setSkillTrashHandlerForTests(previousTrash);
  }

  // Failed trash leaves DB untouched and WeakMap observation MUST survive!
  const after = (await resolveSkillSnapshot({ agentIds: ['a-del'], purpose: 'query' })).resolveAgent('a-del').rows.find(r => r.isCloud);
  assert.equal(after?.enabled, false);
  assert.equal(after?.effective, false);
});

test('stage 1 regression: failed upgrade rollback retains observed legacy declarations and keeps expert disabled', async t => {
  resetSkillWorkspace();
  const name = 's1-repro-upg-rollback';
  const first = name + '-first';
  const second = name + '-second';
  const file1 = writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/one', first);
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/two', second);
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  saveAgentConfigs([{ id: 'a-upg', config: { defaultSkills: [name] } }]);
  addAgentSkill('a-upg', first, false);

  assert.equal((await resolveSkillSnapshot({ agentIds: ['a-upg'], purpose: 'query' })).resolveAgent('a-upg').rows.find(r => r.isCloud)?.enabled, false);
  fs.renameSync(file1, file1 + '.away');

  const zip = await archiveSkill([{ folder: 'one', name: first }, { folder: 'two', name: second }]);
  t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  const challenge = await (await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST',
    body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v2' }),
  }))).json();
  assert.ok(challenge.legacyTargetId);

  const origRenameSync = fs.renameSync;
  fs.renameSync = (() => {
    throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
  }) as typeof fs.renameSync;
  try {
    const res = await installCloud(new NextRequest('http://localhost/api/skills/install-cloud', {
      method: 'POST',
      body: JSON.stringify({ name, url: 'https://example.test/pkg.zip', type: 'expert', fileHash: 'v2', legacyTargetId: challenge.legacyTargetId }),
    }));
    assert.equal(res.status, 500);
  } finally {
    fs.renameSync = origRenameSync;
  }

  const after = (await resolveSkillSnapshot({ agentIds: ['a-upg'], purpose: 'query' })).resolveAgent('a-upg').rows.find(r => r.isCloud);
  assert.equal(after?.enabled, false);
  assert.equal(after?.effective, false);
});

test('stage 1 regression: failed deployment-binding rollback retains observed legacy declarations', async () => {
  resetSkillWorkspace();
  const name = 's1-repro-binding-rollback';
  const first = name + '-first';
  const second = name + '-second';
  const file1 = writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/one', first);
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), name + '/two', second);
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(name);
  saveAgentConfigs([{ id: 'a-bind', config: { defaultSkills: [name] } }]);
  addAgentSkill('a-bind', first, false);

  assert.equal((await resolveSkillSnapshot({ agentIds: ['a-bind'], purpose: 'query' })).resolveAgent('a-bind').rows.find(r => r.isCloud)?.enabled, false);
  fs.renameSync(file1, file1 + '.away');

  const db = getDb();
  db.exec(`CREATE TEMP TRIGGER fail_binding_write BEFORE INSERT ON settings
    BEGIN SELECT RAISE(ABORT, 'simulated binding write failure'); END`);
  try {
    assert.throws(() => ensureDeploymentBinding(db, {
      deploymentId: 'next-deployment',
      configFingerprint: 'a'.repeat(64),
    }), /simulated binding write failure/);
  } finally {
    db.exec('DROP TRIGGER fail_binding_write');
  }

  // Binding reset rolled back -> observed WeakMap entry must still keep expert disabled!
  const after = (await resolveSkillSnapshot({ agentIds: ['a-bind'], purpose: 'query' })).resolveAgent('a-bind').rows.find(r => r.isCloud);
  assert.equal(after?.enabled, false);
  assert.equal(after?.effective, false);
});

test('stage 1 regression: replaced directory .version does not leak, preview lists package declarations, and 409 toggle writes 0 rows', async () => {
  resetSkillWorkspace();
  const replacedName = 's1-repro-replaced-ver';
  upsertCloudSkill(replacedName, null, 'expert', JSON.stringify(['cloud', replacedName, '0', '999999999', '0']));
  const replacedDir = path.join(os.homedir(), '.zerone', 'skills', replacedName);
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), replacedName, 'unrelated-local-skill');
  fs.writeFileSync(path.join(replacedDir, '.version'), '9.9.9');

  const legacyName = 's1-repro-409-flush';
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), legacyName + '/one', legacyName + '-first');
  writeSkill(path.join(os.homedir(), '.zerone', 'skills'), legacyName + '/two', legacyName + '-second');
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES (?, 'expert')").run(legacyName);
  saveAgentConfigs([{ id: 'a-409', config: { defaultSkills: [replacedName, legacyName] } }]);

  // P2: missing cloud row for replaced directory must NOT leak third-party .version.
  const snap = await resolveSkillSnapshot({ agentIds: ['a-409'], purpose: 'settings' });
  const replacedRow = (await snap.viewFor('a-409')).skills.find(s => s.isCloud && s.name === replacedName);
  assert.equal(replacedRow?.reason, 'missing');
  assert.equal(replacedRow?.version, undefined);

  // P3-2b: uninstall preview returns all sorted declarations in the package.
  const preview = await (await uninstallPreview(
    new NextRequest(`http://localhost/api/skills/${legacyName}`),
    { params: Promise.resolve({ name: legacyName }) },
  )).json();
  assert.equal(isSkillUninstallPreview(preview), true);
  assert.deepEqual(preview.declarations, [legacyName + '-first', legacyName + '-second']);
  assert.equal(isSkillUninstallPreview({ targetId: 'id', directory: '/tmp', agents: [], declarations: [123] }), false);

  // P3-1: rejected 409 preference toggle must perform 0 SQLite writes (no premature flush).
  const countBefore = Number(getDb().prepare('SELECT COUNT(*) FROM legacy_installation_declarations').pluck().get());
  const changesBefore = Number(getDb().prepare('SELECT total_changes()').pluck().get());
  const rejected = await agentSkillsToggle(new NextRequest('http://localhost/api/agents/a-409/skills', {
    method: 'POST',
    body: JSON.stringify({ skillName: 'nonexistent-setting-key', enabled: false }),
  }), { params: Promise.resolve({ id: 'a-409' }) });
  assert.equal(rejected.status, 409);
  assert.equal(Number(getDb().prepare('SELECT COUNT(*) FROM legacy_installation_declarations').pluck().get()), countBefore);
  assert.equal(Number(getDb().prepare('SELECT total_changes()').pluck().get()), changesBefore);
});
