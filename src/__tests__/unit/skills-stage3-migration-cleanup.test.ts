import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { GET as skillPreview, DELETE as skillDelete } from '../../app/api/skills/[name]/route';
import { GET as fallbackGet, POST as fallbackPost } from '../../app/api/skills/[name]/fallback/route';
import { GET as migrateGet, POST as migratePost } from '../../app/api/skills/migrate/route';
import { GET as gcGet, POST as gcPost } from '../../app/api/skills/gc/route';
import { publishManagedCloudPackage } from '../../lib/managed-skill-publisher';
import {
  applySkillMigration,
  previewSkillMigration,
  verifySkillMigrationBackup,
} from '../../lib/skill-migration';
import { collectManagedSkillGc } from '../../lib/managed-skill-gc';
import { previewManagedSkillFallbacks } from '../../lib/managed-skill-fallback';
import { hashSkillTree, resolveManagedRootPath } from '../../lib/managed-skill-storage';
import { setSkillTrashHandlerForTests, trashSkillItem } from '../../lib/skill-trash';
import { resolveInstalledCloudSkills, resolveSkillSnapshot, resolveSkills } from '../../lib/skill-resolver';
import { skillTargetId } from '../../lib/skill-installation';
import { startMainControlServer } from '../../../electron/main-control-server';
import {
  getActiveManagedSkill,
  getCloudSkill,
  getDb,
  getManagedSkillVersion,
  getManagedSkillVersions,
  saveAgentConfigs,
  setManagedVersionChoice,
} from '../../lib/db';

function resetWorkspace() {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  for (const dir of [
    path.join(os.homedir(), '.agents', 'skills'),
    path.join(os.homedir(), '.zerone', 'skills'),
    path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages'),
    path.join(process.env.ZERONE_DATA_DIR!, 'skill-backups'),
  ]) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = getDb();
  for (const table of [
    'agent_skills', 'cloud_skills', 'cloud_skill_versions', 'cloud_skill_uninstalls',
    'uninstalled_skill_disables', 'uninstalled_skill_choices', 'uninstalled_pending_skill_disables',
    'pending_skill_disables', 'legacy_skill_resets', 'legacy_installation_declarations',
    'legacy_skill_imports', 'agent_configs',
  ]) db.exec(`DELETE FROM ${table}`);
}

function skillMd(name: string, body: string, aliases: string[] = []) {
  const aliasBlock = aliases.length ? `aliases:\n${aliases.map(alias => `  - ${alias}`).join('\n')}` : '';
  return `---\nname: ${name}\ndescription: ${name} desc\n${aliasBlock}\n---\n${body}`;
}

function writeSkill(root: string, folder: string, relativeFile: string, name: string, body: string, version?: string) {
  const dir = path.join(root, folder);
  const file = path.join(dir, relativeFile);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, skillMd(name, body));
  if (version) fs.writeFileSync(path.join(dir, '.version'), version);
  return file;
}

async function simpleZip(name: string, body: string) {
  const zip = new JSZip();
  zip.file('SKILL.md', skillMd(name, body));
  return zip.generateAsync({ type: 'arraybuffer' });
}

async function publish(name: string, version: string, body: string) {
  setFetchResponse(await simpleZip('managed-cmd', body));
  const res = await publishManagedCloudPackage({
    name,
    url: `https://example.test/${name}-${version}.zip`,
    fileHash: `hash-${version}`,
    type: 'expert',
  }, version);
  return res;
}

let currentFetch: (url: string) => Promise<Response> = async (url) => {
  throw new Error('Unexpected fetch: ' + url);
};

function setFetchResponse(zip: ArrayBuffer) {
  currentFetch = async () => new Response(zip);
}

function installFetchMock(t: test.TestContext) {
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => currentFetch(String(input)));
}

function activeRoot(name: string) {
  const active = getActiveManagedSkill(name);
  assert.ok(active);
  const root = resolveManagedRootPath(active.version.rootPath);
  assert.ok(root);
  return { root: root!, versionId: active.record.activeVersionId, packageId: active.record.packageId };
}

test('stage 3: legacy migration is explicit, read-only preview, backup-verified, idempotent and preserves preferences', async () => {
  resetWorkspace();
  const root = path.join(os.homedir(), '.zerone', 'skills');
  const dir = path.join(root, 'legacy-pkg');
  writeSkill(root, 'legacy-pkg', 'one/SKILL.md', 'legacy-first', 'LEGACY_FIRST', '1.0.0');
  writeSkill(root, 'legacy-pkg', 'two/SKILL.md', 'legacy-second', 'LEGACY_SECOND');
  const db = getDb();
  db.prepare("INSERT INTO cloud_skills (skill_name, file_hash, type, legacy_package) VALUES ('legacy-pkg', 'legacyhash', 'expert', 1)").run();
  const targetId = skillTargetId({ dir, source: 'cloud' })!;
  assert.ok(targetId);
  const agents = ['grant-agent', 'explicit-deny-agent', 'legacy-deny-agent', 'pending-deny-agent', 'reset-agent', 'unbound-agent'];
  saveAgentConfigs(agents.map(id => ({
    id,
    config: { defaultSkills: id === 'reset-agent' ? ['legacy-pkg'] : [], allowedTools: ['*'] },
  })));
  db.prepare("INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked) VALUES ('grant-agent', 'legacy-pkg', 1, 1)").run();
  db.prepare("INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked) VALUES ('explicit-deny-agent', 'legacy-pkg', 0, 1)").run();
  db.prepare("INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked) VALUES ('legacy-deny-agent', 'legacy-first', 0, 0)").run();
  db.prepare("INSERT INTO pending_skill_disables (skill_name, target_id, agent_id) VALUES ('legacy-second', ?, 'pending-deny-agent')").run(targetId);
  db.prepare("INSERT INTO legacy_skill_resets (agent_id, setting_key) VALUES ('reset-agent', 'cloud:legacy:legacy-pkg')").run();

  // Preview must be strictly read-only.
  const beforeRows = db.prepare('SELECT COUNT(*) FROM cloud_skill_versions').pluck().get();
  const previewRes = await migrateGet();
  assert.equal(previewRes.status, 200);
  const preview = await previewRes.json() as Awaited<ReturnType<typeof previewSkillMigration>>;
  assert.equal(preview.packages.length, 1);
  assert.equal(preview.packages[0].kind, 'registered');
  assert.equal(preview.packages[0].requiresConfirmation, false);
  assert.equal(preview.hasPendingChanges, true);
  assert.equal(preview.revision, (await previewSkillMigration()).revision);
  assert.equal(db.prepare('SELECT COUNT(*) FROM cloud_skill_versions').pluck().get(), beforeRows);
  assert.equal(getCloudSkill('legacy-pkg')?.packageId, null);
  assert.equal(fs.readdirSync(path.join(process.env.ZERONE_DATA_DIR!, 'skill-backups')).length, 0);

  // Explicit apply with stale expectedRevision conflicts.
  const stale = await migratePost(new NextRequest('http://localhost/api/skills/migrate', {
    method: 'POST', body: JSON.stringify({ expectedRevision: 'stale' }),
  }));
  assert.equal(stale.status, 409);

  const applyRes = await migratePost(new NextRequest('http://localhost/api/skills/migrate', {
    method: 'POST', body: JSON.stringify({ expectedRevision: preview.revision }),
  }));
  assert.equal(applyRes.status, 200);
  const result = await applyRes.json() as Awaited<ReturnType<typeof applySkillMigration>>;
  assert.equal(result.migrated.length, 1);
  assert.equal(result.migrated[0].kind, 'registered');
  assert.ok(result.backupPath);
  assert.ok(result.backupDigest);
  assert.equal(fs.existsSync(result.backupPath!), true);
  assert.equal(verifySkillMigrationBackup(result.backupPath!), true);
  const backupTampered = JSON.parse(fs.readFileSync(result.backupPath!, 'utf8')) as { digest: string };
  assert.match(backupTampered.digest, /^[a-f0-9]{64}$/);
  assert.equal(fs.existsSync(path.join(dir, 'one', 'SKILL.md')), true);
  assert.equal(fs.readFileSync(path.join(dir, 'one', 'SKILL.md'), 'utf8').includes('LEGACY_FIRST'), true);

  const migrated = getCloudSkill('legacy-pkg')!;
  assert.ok(migrated.packageId);
  assert.notEqual(migrated.packageId, null);
  assert.equal(migrated.legacyPackage, 0);
  assert.ok(migrated.activeVersionId);
  assert.ok(migrated.settingKey && migrated.settingKey !== 'legacy-pkg');
  const version = getManagedSkillVersion(migrated.activeVersionId!)!;
  assert.deepEqual([...version.declarations].sort(), ['legacy-first', 'legacy-second']);
  assert.ok(version.treeHash);
  assert.equal(getManagedSkillVersions('legacy-pkg').length, 1);
  const imported = db.prepare('SELECT * FROM legacy_skill_imports WHERE skill_name = ?').get('legacy-pkg') as { content_fingerprint: string };
  assert.ok(imported.content_fingerprint);

  const rowsFor = async (agentId: string) => (await resolveSkillSnapshot({ agentIds: [agentId], purpose: 'query' }))
    .resolveAgent(agentId).rows.filter(row => row.isCloud);
  const grant = (await rowsFor('grant-agent')).find(row => row.name === 'legacy-first')!;
  assert.equal(grant.enabled, true);
  assert.equal(grant.preference, true);
  assert.equal(grant.preferenceSource, 'explicit');
  assert.equal(grant.effective, true);
  const explicitDeny = (await rowsFor('explicit-deny-agent')).find(row => row.name === 'legacy-first')!;
  assert.equal(explicitDeny.enabled, false);
  assert.equal(explicitDeny.preferenceSource, 'explicit');
  const legacyDeny = (await rowsFor('legacy-deny-agent')).find(row => row.name === 'legacy-first')!;
  assert.equal(legacyDeny.enabled, false);
  assert.equal(legacyDeny.preferenceSource, 'legacy');
  const pendingDeny = (await rowsFor('pending-deny-agent')).find(row => row.name === 'legacy-first')!;
  assert.equal(pendingDeny.enabled, false);
  assert.equal(pendingDeny.preferenceSource, 'legacy');
  const resetRow = (await rowsFor('reset-agent')).find(row => row.name === 'legacy-first')!;
  assert.equal(resetRow.enabled, true);
  assert.equal(resetRow.preference, undefined);
  assert.equal(resetRow.effective, true);
  const unbound = (await rowsFor('unbound-agent')).find(row => row.name === 'legacy-first')!;
  assert.equal(unbound.enabled, false);
  assert.equal(unbound.preference, undefined);
  // Original legacy copy is suppressed, so no duplicate/conflict row appears.
  const snapshot = await resolveSkillSnapshot({ agentIds: ['grant-agent'], purpose: 'query' });
  assert.deepEqual(snapshot.resolveAgent('grant-agent').skills.map(skill => skill.name).sort(), ['legacy-first', 'legacy-second']);

  // Idempotent re-run makes no changes and no new backup.
  const backupCount = fs.readdirSync(path.join(process.env.ZERONE_DATA_DIR!, 'skill-backups')).length;
  const second = await applySkillMigration({ expectedRevision: (await previewSkillMigration()).revision });
  assert.equal(second.noChanges, true);
  assert.equal(second.migrated.length, 0);
  assert.equal(getManagedSkillVersions('legacy-pkg').length, 1);
  assert.equal(fs.readdirSync(path.join(process.env.ZERONE_DATA_DIR!, 'skill-backups')).length, backupCount);

  // Uninstall managed package: unchanged imported legacy copy must not reactivate.
  const params = { params: Promise.resolve({ name: 'legacy-pkg' }) };
  const previewDel = await (await skillPreview(new NextRequest('http://localhost/api/skills/legacy-pkg'), params)).json() as { targetId: string };
  const del = await skillDelete(new NextRequest(`http://localhost/api/skills/legacy-pkg?targetId=${encodeURIComponent(previewDel.targetId)}`, { method: 'DELETE' }), params);
  assert.equal(del.status, 200);
  assert.equal((await resolveSkills({ agentId: 'grant-agent' })).some(row => row.isCloud), false);
  assert.equal((await resolveSkillSnapshot({ agentIds: ['grant-agent'], purpose: 'query' })).resolveAgent('grant-agent').skills.length, 0);
  const status = (await resolveInstalledCloudSkills()).statusOf(['legacy-pkg'])[0];
  assert.equal(status.installed, false);
  assert.equal(status.uninstalled, true);

  // Changing the original copy triggers re-verification instead of permanent path hiding.
  fs.appendFileSync(path.join(dir, 'one', 'SKILL.md'), '\nCHANGED_LOCALLY');
  const changed = await resolveSkillSnapshot({ agentIds: ['grant-agent'], purpose: 'query' });
  assert.equal(changed.resolveAgent('grant-agent').rows.some(row => row.name === 'legacy-first' && row.reason === 'unconfirmed'), true);
  const stalePreview = await previewSkillMigration();
  assert.equal(stalePreview.staleImports.some(entry => entry.skillName === 'legacy-pkg' && entry.reason === 'changed'), true);
});

test('stage 3: marker-only legacy package requires explicit confirmation and preserves explicit choices', async () => {
  resetWorkspace();
  const root = path.join(os.homedir(), '.zerone', 'skills');
  writeSkill(root, 'marker-pkg', 'SKILL.md', 'marker-cmd', 'MARKER_BODY', '1.2.3');
  const db = getDb();
  const dir = path.join(root, 'marker-pkg');
  const targetId = skillTargetId({ dir, source: 'cloud' })!;
  const configs = [
    { id: 'marker-bound', config: { defaultSkills: ['marker-pkg'], allowedTools: ['*'] } },
    { id: 'marker-unbound', config: { allowedTools: ['*'] } },
    { id: 'marker-enabled', config: { allowedTools: ['*'] } },
    { id: 'marker-denied', config: { allowedTools: ['*'] } },
    { id: 'marker-legacy-deny', config: { allowedTools: ['*'] } },
    { id: 'marker-unlocked-grant', config: { allowedTools: ['*'] } },
  ];
  saveAgentConfigs(configs);
  db.prepare("INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked) VALUES ('marker-enabled', 'marker-cmd', 1, 1)").run();
  db.prepare("INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked) VALUES ('marker-denied', 'marker-cmd', 0, 1)").run();
  db.prepare("INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked) VALUES ('marker-legacy-deny', 'marker-cmd', 0, 0)").run();
  db.prepare("INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked) VALUES ('marker-unlocked-grant', 'marker-cmd', 1, 0)").run();

  const preview = await previewSkillMigration();
  const candidate = preview.packages.find(entry => entry.name === 'marker-pkg')!;
  assert.equal(candidate.kind, 'marker-only');
  assert.equal(candidate.requiresConfirmation, true);
  assert.equal(candidate.markerVersion, '1.2.3');
  const early = (await resolveSkills({ agentId: 'marker-unbound' })).find(row => row.name === 'marker-cmd')!;
  assert.equal(early.effective, false);
  assert.equal(early.reason, 'unconfirmed');

  const unconfirmed = await applySkillMigration({ expectedRevision: preview.revision });
  assert.equal(unconfirmed.noChanges, true);
  assert.ok(unconfirmed.skipped.some(item => item.name === 'marker-pkg'));
  assert.equal(getCloudSkill('marker-pkg'), null);

  const applied = await applySkillMigration({
    expectedRevision: (await previewSkillMigration()).revision,
    confirmTargets: [targetId],
  });
  assert.equal(applied.migrated.length, 1);
  assert.equal(applied.migrated[0].kind, 'marker-only');
  assert.ok(applied.backupPath && verifySkillMigrationBackup(applied.backupPath));
  const record = getCloudSkill('marker-pkg')!;
  assert.equal(record.type, null);
  assert.equal(record.legacyPackage, 0);
  assert.ok(record.packageId && record.activeVersionId);
  assert.equal(fs.existsSync(path.join(dir, 'SKILL.md')), true);

  const cloudRow = async (agentId: string) => (await resolveSkillSnapshot({ agentIds: [agentId], purpose: 'query' }))
    .resolveAgent(agentId).rows.find(row => row.isCloud && row.name === 'marker-cmd')!;
  const bound = await cloudRow('marker-bound');
  assert.equal(bound.enabled, true);
  assert.equal(bound.preference, undefined);
  const unbound = await cloudRow('marker-unbound');
  assert.equal(unbound.enabled, true);
  assert.equal(unbound.effective, true);
  assert.equal(unbound.preference, undefined);
  const explicitEnable = await cloudRow('marker-enabled');
  assert.equal(explicitEnable.enabled, true);
  assert.equal(explicitEnable.preferenceSource, 'explicit');
  assert.equal(explicitEnable.effective, true);
  const explicitDeny = await cloudRow('marker-denied');
  assert.equal(explicitDeny.enabled, false);
  assert.equal(explicitDeny.preferenceSource, 'explicit');
  const legacyDeny = await cloudRow('marker-legacy-deny');
  assert.equal(legacyDeny.enabled, false);
  assert.equal(legacyDeny.preferenceSource, 'legacy');
  const unlockedGrant = await cloudRow('marker-unlocked-grant');
  assert.equal(unlockedGrant.enabled, true);
  assert.equal(unlockedGrant.effective, true);
  assert.equal(unlockedGrant.preference, undefined);
});

test('stage 3: migration failure rolls back DB changes, cleans created version dirs, and keeps backup', async () => {
  resetWorkspace();
  const root = path.join(os.homedir(), '.zerone', 'skills');
  writeSkill(root, 'rollback-pkg', 'SKILL.md', 'rollback-cmd', 'ORIGINAL', '1.0.0');
  const db = getDb();
  db.prepare("INSERT INTO cloud_skills (skill_name, file_hash, type, legacy_package) VALUES ('rollback-pkg', 'hash', 'expert', 1)").run();
  db.exec(`CREATE TEMP TRIGGER fail_migration_version_insert BEFORE INSERT ON cloud_skill_versions
    BEGIN SELECT RAISE(ABORT, 'simulated migration failure'); END`);
  try {
    await assert.rejects(() => applySkillMigration(), /simulated migration failure/);
  } finally {
    db.exec('DROP TRIGGER fail_migration_version_insert');
  }
  const record = getCloudSkill('rollback-pkg')!;
  assert.equal(record.packageId, null);
  assert.equal(record.legacyPackage, 1);
  assert.equal(fs.existsSync(path.join(root, 'rollback-pkg', 'SKILL.md')), true);
  assert.equal(db.prepare('SELECT COUNT(*) FROM legacy_skill_imports').pluck().get(), 0);
  assert.deepEqual(fs.readdirSync(path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages')), []);
  const backups = fs.readdirSync(path.join(process.env.ZERONE_DATA_DIR!, 'skill-backups'));
  assert.equal(backups.length, 1);
  assert.equal(verifySkillMigrationBackup(path.join(process.env.ZERONE_DATA_DIR!, 'skill-backups', backups[0])), true);

  const retry = await applySkillMigration();
  assert.equal(retry.migrated.length, 1);
  assert.equal(getCloudSkill('rollback-pkg')?.packageId !== null, true);
});

test('stage 3: local/legacy delete uses mocked trash handler, preserves originals on failure, and managed uninstall never trashes', async t => {
  resetWorkspace();
  const localRoot = path.join(os.homedir(), '.agents', 'skills');
  const localDir = path.join(localRoot, 'trash-local');
  writeSkill(localRoot, 'trash-local', 'SKILL.md', 'trash-cmd', 'TRASH_ME');
  const db = getDb();
  saveAgentConfigs([{ id: 'trash-agent', config: { defaultSkills: [], allowedTools: ['*'] } }]);
  db.prepare("INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked) VALUES ('trash-agent', 'trash-cmd', 0, 1)").run();
  const params = { params: Promise.resolve({ name: 'trash-cmd' }) };
  const preview = await (await skillPreview(new NextRequest('http://localhost/api/skills/trash-cmd'), params)).json() as { targetId: string };
  assert.equal(preview.targetId.startsWith('['), true);

  const previous = setSkillTrashHandlerForTests(async (targetPath) => {
    // Emulate Electron shell.trashItem moving the original away.
    fs.renameSync(targetPath, path.join(process.env.ZERONE_DATA_DIR!, `trash-moved-${Date.now()}-${Math.random().toString(16).slice(2)}`));
  });
  try {
    const del = await skillDelete(new NextRequest(`http://localhost/api/skills/trash-cmd?targetId=${encodeURIComponent(preview.targetId)}`, { method: 'DELETE' }), params);
    assert.equal(del.status, 200);
    assert.equal(fs.existsSync(localDir), false);
    assert.equal(db.prepare("SELECT COUNT(*) FROM agent_skills WHERE agent_id = 'trash-agent' AND skill_name = 'trash-cmd'").pluck().get(), 0);
  } finally {
    setSkillTrashHandlerForTests(previous);
  }

  // Trash failure keeps original files and preferences intact.
  const localDir2 = path.join(localRoot, 'trash-fail');
  writeSkill(localRoot, 'trash-fail', 'SKILL.md', 'trash-fail-cmd', 'KEEP_ME');
  db.prepare("INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked) VALUES ('trash-agent', 'trash-fail-cmd', 0, 1)").run();
  const paramsFail = { params: Promise.resolve({ name: 'trash-fail-cmd' }) };
  const previewFail = await (await skillPreview(new NextRequest('http://localhost/api/skills/trash-fail-cmd'), paramsFail)).json() as { targetId: string };
  const failPrevious = setSkillTrashHandlerForTests(async () => {
    throw new Error('EBUSY: trash unavailable');
  });
  try {
    const res = await skillDelete(new NextRequest(`http://localhost/api/skills/trash-fail-cmd?targetId=${encodeURIComponent(previewFail.targetId)}`, { method: 'DELETE' }), paramsFail);
    assert.equal(res.status, 503);
    const payload = await res.json() as { code: string; directory: string };
    assert.equal(payload.code, 'TRASH_FAILED');
    assert.equal(payload.directory, localDir2);
    assert.equal(fs.existsSync(path.join(localDir2, 'SKILL.md')), true);
    assert.equal(db.prepare("SELECT COUNT(*) FROM agent_skills WHERE agent_id = 'trash-agent' AND skill_name = 'trash-fail-cmd'").pluck().get(), 1);
  } finally {
    setSkillTrashHandlerForTests(failPrevious);
  }

  // A symlink top-level installation trashes the link, not its target directory.
  const realTarget = path.join(process.env.ZERONE_DATA_DIR!, 'real-link-target');
  fs.mkdirSync(realTarget, { recursive: true });
  fs.writeFileSync(path.join(realTarget, 'SKILL.md'), skillMd('linked-cmd', 'LINKED'));
  fs.symlinkSync(realTarget, path.join(localRoot, 'linked-skill'), 'dir');
  const linkParams = { params: Promise.resolve({ name: 'linked-cmd' }) };
  const linkPreview = await (await skillPreview(new NextRequest('http://localhost/api/skills/linked-cmd'), linkParams)).json() as { targetId: string };
  let trashedPath = '';
  const linkPrevious = setSkillTrashHandlerForTests(async (targetPath) => {
    trashedPath = targetPath;
    fs.unlinkSync(targetPath);
  });
  try {
    const del = await skillDelete(new NextRequest(`http://localhost/api/skills/linked-cmd?targetId=${encodeURIComponent(linkPreview.targetId)}`, { method: 'DELETE' }), linkParams);
    assert.equal(del.status, 200);
    assert.equal(trashedPath, path.join(localRoot, 'linked-skill'));
    assert.equal(fs.existsSync(path.join(realTarget, 'SKILL.md')), true);
  } finally {
    setSkillTrashHandlerForTests(linkPrevious);
  }

  // Managed uninstall deactivates without invoking Trash and preserves version files.
  installFetchMock(t);
  setFetchResponse(await simpleZip('managed-cmd', 'MANAGED_KEEP'));
  const published = await publishManagedCloudPackage({ name: 'managed-keep', url: 'https://example.test/keep.zip', type: 'expert', fileHash: 'keep-hash' }, '1.0.0');
  assert.equal(published.status, 200);
  const managedRoot = activeRoot('managed-keep').root;
  const managedParams = { params: Promise.resolve({ name: 'managed-keep' }) };
  const managedPreview = await (await skillPreview(new NextRequest('http://localhost/api/skills/managed-keep'), managedParams)).json() as { targetId: string };
  let trashCalled = false;
  const managedPrevious = setSkillTrashHandlerForTests(async () => { trashCalled = true; });
  try {
    const del = await skillDelete(new NextRequest(`http://localhost/api/skills/managed-keep?targetId=${encodeURIComponent(managedPreview.targetId)}`, { method: 'DELETE' }), managedParams);
    assert.equal(del.status, 200);
    assert.equal(trashCalled, false);
    assert.equal(fs.existsSync(managedRoot), true);
    assert.equal(getCloudSkill('managed-keep')?.activeVersionId, null);
  } finally {
    setSkillTrashHandlerForTests(managedPrevious);
  }
});

test('stage 3: main control service authenticates, restricts paths, and invokes trashItem', async () => {
  const allowedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-control-root-'));
  const allowedChild = path.join(allowedRoot, 'skill-a');
  fs.mkdirSync(allowedChild);
  const calls: string[] = [];
  let shouldFail = false;
  const control = await startMainControlServer({
    token: 'test-token',
    allowedRoots: [allowedRoot],
    trashItem: async (targetPath) => {
      calls.push(targetPath);
      if (shouldFail) throw new Error('trash exploded');
    },
  });
  try {
    const url = `http://127.0.0.1:${control.port}/trash-item`;
    const unauthorized = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: allowedChild }),
    });
    assert.equal(unauthorized.status, 401);
    const forbidden = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-token' },
      body: JSON.stringify({ path: '/etc' }),
    });
    assert.equal(forbidden.status, 403);
    const ok = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-token' },
      body: JSON.stringify({ path: allowedChild }),
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(calls, [allowedChild]);
    shouldFail = true;
    const failed = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-token' },
      body: JSON.stringify({ path: allowedChild }),
    });
    assert.equal(failed.status, 500);
    assert.equal((await failed.json() as { ok: boolean }).ok, false);

    // Production HTTP bridge used by the Next.js server process.
    const previousHandler = setSkillTrashHandlerForTests(undefined);
    const previousPort = process.env.ZERONE_MAIN_CONTROL_PORT;
    const previousToken = process.env.ZERONE_MAIN_CONTROL_TOKEN;
    process.env.ZERONE_MAIN_CONTROL_PORT = String(control.port);
    process.env.ZERONE_MAIN_CONTROL_TOKEN = 'test-token';
    shouldFail = false;
    try {
      const callsBeforeBridge = calls.length;
      await trashSkillItem(allowedChild);
      assert.equal(calls.length, callsBeforeBridge + 1);
      assert.equal(calls.at(-1), allowedChild);
    } finally {
      setSkillTrashHandlerForTests(previousHandler);
      if (previousPort === undefined) delete process.env.ZERONE_MAIN_CONTROL_PORT;
      else process.env.ZERONE_MAIN_CONTROL_PORT = previousPort;
      if (previousToken === undefined) delete process.env.ZERONE_MAIN_CONTROL_TOKEN;
      else process.env.ZERONE_MAIN_CONTROL_TOKEN = previousToken;
    }
  } finally {
    await control.close();
    fs.rmSync(allowedRoot, { recursive: true, force: true });
  }
});

test('stage 3: fallback API selects verified older version when active managed root is missing', async t => {
  resetWorkspace();
  installFetchMock(t);
  saveAgentConfigs([{ id: 'fallback-agent', config: { defaultSkills: ['fallback-pkg'], allowedTools: ['*'] } }]);
  assert.equal((await publish('fallback-pkg', '1.0.0', 'OLDER_V1_BODY')).status, 200);
  const v1 = activeRoot('fallback-pkg');
  assert.equal((await publish('fallback-pkg', '2.0.0', 'ACTIVE_V2_BODY')).status, 200);
  const v2 = activeRoot('fallback-pkg');
  fs.rmSync(v2.root, { recursive: true, force: true });
  assert.equal(fs.existsSync(v2.root), false);

  const params = { params: Promise.resolve({ name: 'fallback-pkg' }) };
  const previewRes = await fallbackGet(new NextRequest('http://localhost/api/skills/fallback-pkg/fallback'), params);
  assert.equal(previewRes.status, 200);
  const preview = await previewRes.json() as Awaited<ReturnType<typeof previewManagedSkillFallbacks>> & object;
  assert.equal(preview.activeUsable, false);
  assert.equal(preview.activeIssue, 'missing-directory');
  assert.equal(preview.fallbacks.length, 1);
  assert.equal(preview.fallbacks[0].versionId, v1.versionId);
  assert.equal(preview.fallbacks[0].version, '1.0.0');
  assert.equal(preview.revision, getCloudSkill('fallback-pkg')!.revision);

  // Stale expectedRevision conflicts.
  const stale = await fallbackPost(new NextRequest('http://localhost/api/skills/fallback-pkg/fallback', {
    method: 'POST', body: JSON.stringify({ versionId: v1.versionId, expectedRevision: 0 }),
  }), params);
  assert.equal(stale.status, 409);

  // Modify v1 would fail verification; restore original for successful fallback test via fresh version? First test bad version rejection using a new package.
  const activated = await fallbackPost(new NextRequest('http://localhost/api/skills/fallback-pkg/fallback', {
    method: 'POST', body: JSON.stringify({ expectedRevision: preview.revision }),
  }), params);
  assert.equal(activated.status, 200);
  const payload = await activated.json() as { versionId: string; revision: number; version: string };
  assert.equal(payload.versionId, v1.versionId);
  assert.equal(payload.version, '1.0.0');
  assert.equal(getCloudSkill('fallback-pkg')!.activeVersionId, v1.versionId);
  // Fallback defaults to pinning the selected version so following-latest
  // automatic updates cannot reinstall the broken version on the next cycle.
  assert.equal(getCloudSkill('fallback-pkg')!.versionChoice, '1.0.0');
  setFetchResponse(await simpleZip('managed-cmd', 'AUTO_V3_BODY'));
  const autoUpdate = await publishManagedCloudPackage({
    name: 'fallback-pkg',
    url: 'https://example.test/fallback-pkg-3.0.0.zip',
    fileHash: 'hash-3.0.0',
    type: 'expert',
    automatic: true,
  }, '3.0.0');
  assert.equal(autoUpdate.status, 200);
  assert.equal((await autoUpdate.json() as { skipped?: boolean }).skipped, true);
  assert.equal(getCloudSkill('fallback-pkg')!.activeVersionId, v1.versionId);
  const rows = await resolveSkills({ agentId: 'fallback-agent', includeContent: true });
  const row = rows.find(item => item.isCloud && item.name === 'fallback-pkg')!;
  assert.match(row.content ?? '', /OLDER_V1_BODY/);
  assert.equal(row.effective, true);

  // Modified and invalid old versions are rejected, not selected.
  assert.equal((await publish('corrupt-pkg', '1.0.0', 'CORRUPT_V1')).status, 200);
  const corruptV1 = activeRoot('corrupt-pkg');
  assert.equal((await publish('corrupt-pkg', '2.0.0', 'CORRUPT_V2')).status, 200);
  const corruptV2 = activeRoot('corrupt-pkg');
  fs.rmSync(corruptV2.root, { recursive: true, force: true });
  fs.appendFileSync(path.join(corruptV1.root, 'corrupt-pkg', 'SKILL.md'), '\nTAMPERED');
  const corruptPreview = await previewManagedSkillFallbacks('corrupt-pkg');
  assert.equal(corruptPreview?.fallbacks.length, 0);
  assert.equal(corruptPreview?.rejected.some(item => item.versionId === corruptV1.versionId && item.reason === 'modified'), true);
  const corruptPost = await fallbackPost(new NextRequest('http://localhost/api/skills/corrupt-pkg/fallback', {
    method: 'POST', body: JSON.stringify({ versionId: corruptV1.versionId }),
  }), { params: Promise.resolve({ name: 'corrupt-pkg' }) });
  assert.equal(corruptPost.status, 409);

  // Tampered active and fallback trees are compared with recorded hashes.
  assert.notEqual(hashSkillTree(v1.root), '');
  assert.equal(await previewManagedSkillFallbacks('unknown-pkg'), null);
});

test('stage 3: GC retains active, pinned, rollback and modified versions while deleting older verified versions and stale staging', async t => {
  resetWorkspace();
  installFetchMock(t);
  for (const [version, body] of [
    ['1.0.0', 'GC_V1'], ['2.0.0', 'GC_V2'], ['3.0.0', 'GC_V3'], ['4.0.0', 'GC_V4'], ['5.0.0', 'GC_V5'],
  ]) {
    assert.equal((await publish('gc-pkg', version, body)).status, 200);
  }
  const versions = getManagedSkillVersions('gc-pkg');
  const byVersion = new Map(versions.map(version => [version.version, version]));
  const v1Root = resolveManagedRootPath(byVersion.get('1.0.0')!.rootPath)!;
  const v2Root = resolveManagedRootPath(byVersion.get('2.0.0')!.rootPath)!;
  const v3Root = resolveManagedRootPath(byVersion.get('3.0.0')!.rootPath)!;
  const v4Root = resolveManagedRootPath(byVersion.get('4.0.0')!.rootPath)!;
  const v5Root = resolveManagedRootPath(byVersion.get('5.0.0')!.rootPath)!;
  // Pinned version (1.0.0) is not active but must survive GC.
  assert.ok(setManagedVersionChoice('gc-pkg', '1.0.0') !== null);
  // Oldest candidate (3.0.0) is verified and unmodified -> removable.
  // 4.0.0 is newest verified rollback candidate -> retained.
  // 2.0.0 is user-modified -> retained rather than deleted.
  fs.appendFileSync(path.join(v2Root, 'gc-pkg', 'SKILL.md'), '\nUSER_MODIFIED');

  const packageId = getCloudSkill('gc-pkg')!.packageId!;
  const packageDir = path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages', packageId);
  const staleStaging = path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages', '.staging-old');
  const freshStaging = path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages', '.staging-fresh');
  fs.mkdirSync(staleStaging, { recursive: true });
  fs.mkdirSync(freshStaging, { recursive: true });
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(staleStaging, old, old);
  const strayVersion = path.join(packageDir, 'stray-version');
  fs.mkdirSync(path.join(strayVersion, 'root', 'gc-pkg'), { recursive: true });
  fs.writeFileSync(path.join(strayVersion, 'root', 'gc-pkg', 'SKILL.md'), skillMd('managed-cmd', 'STRAY'));

  const previewRes = await gcGet();
  assert.equal(previewRes.status, 200);
  const preview = await previewRes.json() as Awaited<ReturnType<typeof collectManagedSkillGc>>;
  assert.equal(preview.dryRun, true);
  assert.deepEqual(preview.removedVersions.map(item => item.version), ['3.0.0']);
  const previewReasons = new Map(preview.retainedVersions.map(item => [item.version, item.reasons ?? []]));
  assert.ok(previewReasons.get('5.0.0')?.includes('active'));
  assert.ok(previewReasons.get('1.0.0')?.includes('pinned'));
  assert.ok(previewReasons.get('4.0.0')?.includes('rollback'));
  assert.ok(previewReasons.get('2.0.0')?.includes('modified'));
  assert.equal(preview.removedStagingDirs.includes(staleStaging), true);
  assert.equal(preview.removedStagingDirs.includes(freshStaging), false);
  assert.equal(preview.skipped.some(item => item.path === strayVersion && item.reason === 'unrecorded-version-directory'), true);
  // Dry run deletes nothing.
  for (const root of [v1Root, v2Root, v3Root, v4Root, v5Root]) assert.equal(fs.existsSync(root), true);
  assert.equal(fs.existsSync(staleStaging), true);

  const actualRes = await gcPost(new NextRequest('http://localhost/api/skills/gc', {
    method: 'POST', body: JSON.stringify({ stagingMaxAgeMs: 60_000 }),
  }));
  assert.equal(actualRes.status, 200);
  const actual = await actualRes.json() as Awaited<ReturnType<typeof collectManagedSkillGc>>;
  assert.equal(actual.dryRun, false);
  assert.deepEqual(actual.removedVersions.map(item => item.version), ['3.0.0']);
  assert.equal(fs.existsSync(v3Root), false);
  assert.equal(getManagedSkillVersions('gc-pkg').some(version => version.version === '3.0.0'), false);
  for (const root of [v1Root, v2Root, v4Root, v5Root]) assert.equal(fs.existsSync(root), true);
  assert.equal(fs.existsSync(staleStaging), false);
  assert.equal(fs.existsSync(freshStaging), true);
  assert.equal(fs.existsSync(strayVersion), true);
  const active = getCloudSkill('gc-pkg')!;
  assert.equal(active.activeVersionId, byVersion.get('5.0.0')!.versionId);

  // Uninstalled package keeps its newest restore candidate and removes older ones.
  assert.equal((await publish('gc-uninstalled', '1.0.0', 'UI_V1')).status, 200);
  const uiV1 = activeRoot('gc-uninstalled');
  assert.equal((await publish('gc-uninstalled', '2.0.0', 'UI_V2')).status, 200);
  const uiV2 = activeRoot('gc-uninstalled');
  const uiParams = { params: Promise.resolve({ name: 'gc-uninstalled' }) };
  const uiPreview = await (await skillPreview(new NextRequest('http://localhost/api/skills/gc-uninstalled'), uiParams)).json() as { targetId: string };
  const uiDel = await skillDelete(new NextRequest(`http://localhost/api/skills/gc-uninstalled?targetId=${encodeURIComponent(uiPreview.targetId)}`, { method: 'DELETE' }), uiParams);
  assert.equal(uiDel.status, 200);
  const uiGc = await collectManagedSkillGc();
  assert.equal(uiGc.removedVersions.some(item => item.skillName === 'gc-uninstalled' && item.version === '1.0.0'), true);
  assert.equal(fs.existsSync(uiV1.root), false);
  assert.equal(fs.existsSync(uiV2.root), true);
  assert.equal(uiGc.retainedVersions.some(item => item.skillName === 'gc-uninstalled'
    && item.version === '2.0.0' && item.reasons?.includes('uninstalled-restore')), true);
});
