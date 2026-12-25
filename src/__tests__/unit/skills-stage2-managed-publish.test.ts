import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { POST as installCloudRoute } from '../../app/api/skills/install-cloud/route';
import { GET as versionsGet, POST as versionsPost } from '../../app/api/skills/[name]/versions/route';
import { GET as skillPreview, DELETE as skillDelete } from '../../app/api/skills/[name]/route';
import { resolveInstalledCloudSkills, resolveSkillSnapshot, resolveSkills } from '../../lib/skill-resolver';
import { resolveManagedRootPath } from '../../lib/managed-skill-storage';
import {
  getActiveManagedSkill, getCloudSkill, getDb, getManagedSkillVersions, saveAgentConfigs, upsertCloudSkill,
} from '../../lib/db';
import { ensureDeploymentBinding } from '../../lib/db/deployment-binding';
import { GET as skillsRouteGet } from '../../app/api/skills/route';
import { isSkillUninstallPreview } from '../../lib/skill-uninstall';
import { portableSkillLinks } from '../../lib/managed-skill-storage';
import { closeDb } from '../../lib/db';

function resetWorkspace() {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  assert.equal(os.homedir(), process.env.HOME);
  for (const dir of [
    path.join(os.homedir(), '.agents', 'skills'),
    path.join(os.homedir(), '.zerone', 'skills'),
    path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages'),
  ]) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = getDb();
  for (const table of [
    'agent_skills', 'cloud_skills', 'cloud_skill_versions', 'cloud_skill_uninstalls',
    'uninstalled_skill_disables', 'uninstalled_skill_choices', 'uninstalled_pending_skill_disables',
    'pending_skill_disables', 'legacy_skill_resets', 'legacy_installation_declarations', 'agent_configs',
  ]) db.exec(`DELETE FROM ${table}`);
}

function writeLocalSkill(root: string, folder: string, name: string, body = 'Body', aliases: string[] = []) {
  const dir = path.join(root, folder);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  const aliasBlock = aliases.length ? `aliases:\n${aliases.map(alias => `  - ${alias}`).join('\n')}` : '';
  fs.writeFileSync(file, `---\nname: ${name}\ndescription: ${name} desc\n${aliasBlock}\n---\n${body}`);
  return file;
}

function skillMd(name: string, body: string, aliases: string[] = []) {
  const aliasBlock = aliases.length ? `aliases:\n${aliases.map(alias => `  - ${alias}`).join('\n')}` : '';
  return `---\nname: ${name}\ndescription: ${name} desc\n${aliasBlock}\n---\n${body}`;
}

async function archiveSkill(files: Record<string, string>) {
  const zip = new JSZip();
  for (const [file, content] of Object.entries(files)) zip.file(file, content);
  return zip.generateAsync({ type: 'arraybuffer' });
}

async function simpleZip(name: string, body: string, extra: Record<string, string> = {}) {
  return archiveSkill({ 'SKILL.md': skillMd(name, body), ...extra });
}

function mockFetch(t: test.TestContext) {
  let impl: (url: string, init?: RequestInit) => Promise<Response> = async (url) => {
    throw new Error('Unexpected fetch: ' + url);
  };
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    return impl(String(input), init);
  });
  return (next: typeof impl) => { impl = next; };
}

async function installCloud(body: Record<string, unknown>) {
  return installCloudRoute(new NextRequest('http://localhost/api/skills/install-cloud', {
    method: 'POST',
    body: JSON.stringify({ type: 'expert', url: 'https://example.test/pkg.zip', ...body }),
  }));
}

async function uninstallManaged(name: string) {
  const params = { params: Promise.resolve({ name }) };
  const previewRes = await skillPreview(new NextRequest(`http://localhost/api/skills/${name}`), params);
  assert.equal(previewRes.status, 200);
  const preview = await previewRes.json() as { targetId: string; directory: string };
  const del = await skillDelete(
    new NextRequest(`http://localhost/api/skills/${name}?targetId=${encodeURIComponent(preview.targetId)}`, { method: 'DELETE' }),
    params,
  );
  return { preview, del };
}

function activeRoot(name: string) {
  const active = getActiveManagedSkill(name);
  assert.ok(active);
  const root = resolveManagedRootPath(active.version.rootPath);
  assert.ok(root);
  return root!;
}

test('stage 2: new installs publish into isolated managed version storage without touching user dirs', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  setFetch(async () => new Response(await simpleZip('managed-cmd', 'MANAGED_V1_BODY')));
  saveAgentConfigs([{ id: 's2-agent', config: { defaultSkills: ['pkg-a'], allowedTools: ['*'] } }]);

  const res = await installCloud({ name: 'pkg-a', fileHash: 'h1' });
  assert.equal(res.status, 200);
  const payload = await res.json() as { success: boolean; packageId: string; versionId: string };
  assert.equal(payload.success, true);
  assert.ok(payload.packageId && payload.versionId);

  assert.equal(fs.existsSync(path.join(os.homedir(), '.zerone', 'skills', 'pkg-a')), false);
  assert.equal(fs.existsSync(path.join(os.homedir(), '.agents', 'skills', 'pkg-a')), false);
  const root = activeRoot('pkg-a');
  assert.ok(root.startsWith(path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages', payload.packageId, payload.versionId, 'root')));
  assert.match(fs.readFileSync(path.join(root, 'pkg-a', 'SKILL.md'), 'utf8'), /MANAGED_V1_BODY/);

  const active = getActiveManagedSkill('pkg-a')!;
  assert.equal(active.record.activeVersionId, payload.versionId);
  assert.equal(active.version.declarations.includes('managed-cmd'), true);

  const rows = await resolveSkills({ agentId: 's2-agent', includeContent: true });
  const cloudRow = rows.find(row => row.isCloud && row.name === 'pkg-a');
  assert.equal(cloudRow?.enabled, true);
  assert.equal(cloudRow?.effective, true);
  assert.equal(cloudRow?.version, 'h1');
  assert.ok(cloudRow?.filePath?.startsWith(root));
  assert.match(cloudRow?.content ?? '', /MANAGED_V1_BODY/);

  const snapshot = await resolveSkillSnapshot({ agentIds: ['s2-agent'], purpose: 'query' });
  assert.deepEqual(snapshot.resolveAgent('s2-agent').skills.map(skill => skill.name), ['managed-cmd']);
  const installed = await resolveInstalledCloudSkills();
  assert.ok(installed.installedPackages.some(item => item.name === 'pkg-a'));
});

test('stage 2: updates keep independent immutable versions and never touch user files', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  saveAgentConfigs([{ id: 's2-agent', config: { defaultSkills: ['pkg-u'], allowedTools: ['*'] } }]);
  const userNote = writeLocalSkill(path.join(os.homedir(), '.agents', 'skills'), 'pkg-u', 'user-copy', 'USER_OWNED_BODY');

  setFetch(async () => new Response(await simpleZip('managed-cmd', 'UPDATE_V1', { 'notes.txt': 'v1-note' })));
  assert.equal((await installCloud({ name: 'pkg-u', fileHash: 'h1' })).status, 200);
  const v1Root = activeRoot('pkg-u');
  const v1VersionId = getCloudSkill('pkg-u')!.activeVersionId!;
  const v1File = fs.readFileSync(path.join(v1Root, 'pkg-u', 'SKILL.md'), 'utf8');

  setFetch(async () => new Response(await simpleZip('managed-cmd', 'UPDATE_V2', { 'notes.txt': 'v2-note' })));
  assert.equal((await installCloud({ name: 'pkg-u', fileHash: 'h2' })).status, 200);
  const v2Root = activeRoot('pkg-u');
  const v2VersionId = getCloudSkill('pkg-u')!.activeVersionId!;
  assert.notEqual(v1VersionId, v2VersionId);
  assert.notEqual(v1Root, v2Root);
  assert.equal(fs.readFileSync(path.join(v1Root, 'pkg-u', 'SKILL.md'), 'utf8'), v1File);
  assert.match(fs.readFileSync(path.join(v2Root, 'pkg-u', 'SKILL.md'), 'utf8'), /UPDATE_V2/);
  assert.equal(fs.readFileSync(path.join(v2Root, 'pkg-u', 'notes.txt'), 'utf8'), 'v2-note');
  assert.equal(fs.readFileSync(userNote, 'utf8').includes('USER_OWNED_BODY'), true);
  assert.equal(getManagedSkillVersions('pkg-u').length, 2);

  const rows = await resolveSkills({ agentId: 's2-agent', includeContent: true });
  const cloudRow = rows.find(row => row.isCloud && row.name === 'pkg-u');
  assert.ok(cloudRow?.filePath?.startsWith(v2Root));
  assert.match(cloudRow?.content ?? '', /UPDATE_V2/);
  assert.equal(cloudRow?.version, 'h2');
});

test('stage 2: download, validation and commit failures leave the active version usable', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  saveAgentConfigs([{ id: 's2-agent', config: { defaultSkills: ['pkg-f'], allowedTools: ['*'] } }]);
  setFetch(async () => new Response(await simpleZip('managed-cmd', 'STABLE_V1')));
  assert.equal((await installCloud({ name: 'pkg-f', fileHash: 'h1' })).status, 200);
  const stableVersionId = getCloudSkill('pkg-f')!.activeVersionId!;
  const stableRoot = activeRoot('pkg-f');
  const packageId = getCloudSkill('pkg-f')!.packageId!;

  setFetch(async () => new Response(null, { status: 503 }));
  assert.equal((await installCloud({ name: 'pkg-f', fileHash: 'h2' })).status, 502);
  assert.equal(getCloudSkill('pkg-f')!.activeVersionId, stableVersionId);

  setFetch(async () => new Response(await archiveSkill({ 'readme.txt': 'no declaration here' })));
  assert.equal((await installCloud({ name: 'pkg-f', fileHash: 'h3' })).status, 422);
  assert.equal(getCloudSkill('pkg-f')!.activeVersionId, stableVersionId);
  assert.equal(getManagedSkillVersions('pkg-f').length, 1);

  const db = getDb();
  db.exec(`CREATE TEMP TRIGGER fail_managed_version_insert BEFORE INSERT ON cloud_skill_versions
    BEGIN SELECT RAISE(ABORT, 'simulated managed commit failure'); END`);
  try {
    setFetch(async () => new Response(await simpleZip('managed-cmd', 'BROKEN_V4')));
    assert.equal((await installCloud({ name: 'pkg-f', fileHash: 'h4' })).status, 500);
  } finally {
    db.exec('DROP TRIGGER fail_managed_version_insert');
  }
  assert.equal(getCloudSkill('pkg-f')!.activeVersionId, stableVersionId);
  assert.equal(getManagedSkillVersions('pkg-f').length, 1);
  const versionDirs = fs.readdirSync(path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages', packageId));
  assert.deepEqual(versionDirs, [stableVersionId]);
  const snapshot = await resolveSkillSnapshot({ agentIds: ['s2-agent'], purpose: 'query' });
  const content = (await resolveSkills({ agentId: 's2-agent', includeContent: true }))
    .find(row => row.isCloud && row.name === 'pkg-f')?.content ?? '';
  assert.match(content, /STABLE_V1/);
  assert.equal(activeRoot('pkg-f'), stableRoot);
  assert.deepEqual(snapshot.resolveAgent('s2-agent').skills.map(skill => skill.name), ['managed-cmd']);
});

test('stage 2: concurrent publishes with the same expected revision conflict and only the winner becomes active', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  saveAgentConfigs([{ id: 's2-agent', config: { defaultSkills: ['pkg-c'], allowedTools: ['*'] } }]);
  setFetch(async () => new Response(await simpleZip('managed-cmd', 'CONCURRENT_V1')));
  assert.equal((await installCloud({ name: 'pkg-c', fileHash: 'h1' })).status, 200);
  const startRevision = getCloudSkill('pkg-c')!.revision;

  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let started = 0;
  let announce!: () => void;
  const bothStarted = new Promise<void>(resolve => { announce = resolve; });
  const zips = new Map<string, ArrayBuffer>();
  zips.set('v2.zip', await simpleZip('managed-cmd', 'CONCURRENT_V2'));
  zips.set('v3.zip', await simpleZip('managed-cmd', 'CONCURRENT_V3'));
  setFetch(async (url) => {
    if (url.endsWith('/v2.zip') || url.endsWith('/v3.zip')) {
      started++;
      if (started === 2) announce();
      await gate;
      return new Response(zips.get(url.endsWith('/v2.zip') ? 'v2.zip' : 'v3.zip')!);
    }
    throw new Error('Unexpected fetch: ' + url);
  });
  const p2 = installCloud({ name: 'pkg-c', url: 'https://example.test/v2.zip', fileHash: 'h2', expectedRevision: startRevision });
  const p3 = installCloud({ name: 'pkg-c', url: 'https://example.test/v3.zip', fileHash: 'h3', expectedRevision: startRevision });
  await bothStarted;
  release();
  const responses = await Promise.all([p2, p3]);
  const statuses = responses.map(response => response.status).sort();
  assert.deepEqual(statuses, [200, 409]);
  const winnerIndex = responses.findIndex(response => response.status === 200);
  const loserIndex = winnerIndex === 0 ? 1 : 0;
  const winner = await responses[winnerIndex]!.json() as { versionId: string; packageId: string };
  const loser = await responses[loserIndex]!.json() as unknown;
  assert.ok(loser);
  const active = getActiveManagedSkill('pkg-c')!;
  assert.equal(active.record.activeVersionId, winner.versionId);
  assert.equal(getManagedSkillVersions('pkg-c').length, 2);
  const dirs = fs.readdirSync(path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages', winner.packageId));
  assert.equal(dirs.includes(winner.versionId), true);
  assert.equal(dirs.filter(name => name !== winner.versionId).length, 1);
  const content = (await resolveSkills({ agentId: 's2-agent', includeContent: true }))
    .find(row => row.isCloud && row.name === 'pkg-c')?.content ?? '';
  assert.match(content, winnerIndex === 0 ? /CONCURRENT_V2/ : /CONCURRENT_V3/);
});

test('stage 2: uninstall revokes the active version, preserves files/preferences, blocks automatic reinstall and restores via publish', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  saveAgentConfigs([{ id: 's2-agent', config: { defaultSkills: ['pkg-r'], allowedTools: ['*'] } }]);
  writeLocalSkill(path.join(os.homedir(), '.agents', 'skills'), 'pkg-r-local', 'managed-cmd', 'LOCAL_FALLBACK_BODY');
  setFetch(async () => new Response(await simpleZip('managed-cmd', 'RESTORE_V1')));
  assert.equal((await installCloud({ name: 'pkg-r', fileHash: 'h1' })).status, 200);
  const v1Root = activeRoot('pkg-r');
  const packageId = getCloudSkill('pkg-r')!.packageId!;
  const v1VersionId = getCloudSkill('pkg-r')!.activeVersionId!;

  const { preview, del } = await uninstallManaged('pkg-r');
  assert.equal(del.status, 200);
  assert.equal(path.resolve(preview.directory), path.resolve(v1Root));
  assert.equal(fs.existsSync(v1Root), true);
  const afterUninstall = getCloudSkill('pkg-r')!;
  assert.equal(afterUninstall.packageId, packageId);
  assert.equal(afterUninstall.activeVersionId, null);
  assert.equal(getManagedSkillVersions('pkg-r').length, 1);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM cloud_skill_uninstalls WHERE skill_name = ?').pluck().get('pkg-r'), 1);

  const rows = await resolveSkills({ agentId: 's2-agent', includeContent: true });
  assert.equal(rows.some(row => row.isCloud && row.name === 'pkg-r'), false);
  const localRow = rows.find(row => row.name === 'managed-cmd');
  assert.equal(localRow?.isCloud, false);
  assert.equal(localRow?.effective, true);
  assert.match(localRow?.content ?? '', /LOCAL_FALLBACK_BODY/);
  const status = (await resolveInstalledCloudSkills()).statusOf(['pkg-r'])[0];
  assert.equal(status.installed, false);
  assert.equal(status.uninstalled, true);

  setFetch(async url => { throw new Error('automatic reinstall must not download: ' + url); });
  const automatic = await installCloud({ name: 'pkg-r', automatic: true, fileHash: 'h2' });
  assert.equal(automatic.status, 200);
  assert.equal((await automatic.json() as { skipped?: boolean }).skipped, true);
  assert.equal(getCloudSkill('pkg-r')!.activeVersionId, null);

  setFetch(async () => new Response(await simpleZip('managed-cmd', 'RESTORED_V2')));
  const restored = await installCloud({ name: 'pkg-r', fileHash: 'h2', restoreAgentId: 's2-agent' });
  assert.equal(restored.status, 200);
  const restoredPayload = await restored.json() as { versionId: string };
  assert.notEqual(restoredPayload.versionId, v1VersionId);
  assert.equal(getCloudSkill('pkg-r')!.activeVersionId, restoredPayload.versionId);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM cloud_skill_uninstalls WHERE skill_name = ?').pluck().get('pkg-r'), 0);
  assert.equal(getManagedSkillVersions('pkg-r').length, 2);
  const restoredRows = await resolveSkills({ agentId: 's2-agent', includeContent: true });
  const restoredCloud = restoredRows.find(row => row.isCloud && row.name === 'pkg-r');
  assert.equal(restoredCloud?.effective, true);
  assert.match(restoredCloud?.content ?? '', /RESTORED_V2/);
});

test('stage 2: pinned versions ignore automatic updates until an explicit version switch', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  const v1Zip = await simpleZip('managed-cmd', 'PINNED_V1');
  const v2Zip = await simpleZip('managed-cmd', 'PINNED_V2');
  const versionList = [
    { version: '2.0.0', file_name: 'v2.zip', file_hash: 'h2' },
    { version: '1.0.0', file_name: 'v1.zip', file_hash: 'h1' },
  ];
  setFetch(async (url) => {
    if (url.endsWith('/version.json')) return Response.json(versionList);
    if (url.endsWith('/v1.zip')) return new Response(v1Zip);
    if (url.endsWith('/v2.zip')) return new Response(v2Zip);
    throw new Error('Unexpected fetch: ' + url);
  });
  const params = { params: Promise.resolve({ name: 'pkg-pin' }) };
  const pinned = await versionsPost(new NextRequest('http://localhost/api/skills/pkg-pin/versions', {
    method: 'POST', body: JSON.stringify({ version: '1.0.0' }),
  }), params);
  assert.equal(pinned.status, 200);
  assert.equal(getActiveManagedSkill('pkg-pin')!.version.version, '1.0.0');
  assert.equal(getCloudSkill('pkg-pin')!.versionChoice, '1.0.0');
  const v1VersionId = getCloudSkill('pkg-pin')!.activeVersionId!;

  const versions = await (await versionsGet(new NextRequest('http://localhost/api/skills/pkg-pin/versions'), params)).json() as {
    currentVersion: string; latestVersion: string; hasUpdate: boolean;
  };
  assert.equal(versions.currentVersion, '1.0.0');
  assert.equal(versions.latestVersion, '2.0.0');
  assert.equal((await resolveInstalledCloudSkills()).statusOf(['pkg-pin'])[0].pinnedVersion, '1.0.0');

  const automatic = await installCloud({ name: 'pkg-pin', url: 'https://example.test/v2.zip', fileHash: 'h2', automatic: true });
  assert.equal(automatic.status, 200);
  assert.equal((await automatic.json() as { skipped?: boolean }).skipped, true);
  assert.equal(getCloudSkill('pkg-pin')!.activeVersionId, v1VersionId);
  assert.equal(getManagedSkillVersions('pkg-pin').length, 1);

  const switched = await versionsPost(new NextRequest('http://localhost/api/skills/pkg-pin/versions', {
    method: 'POST', body: JSON.stringify({ version: '2.0.0' }),
  }), params);
  assert.equal(switched.status, 200);
  assert.equal(getActiveManagedSkill('pkg-pin')!.version.version, '2.0.0');
  assert.equal(getCloudSkill('pkg-pin')!.versionChoice, '2.0.0');
  assert.notEqual(getCloudSkill('pkg-pin')!.activeVersionId, v1VersionId);
  const content = (await resolveSkills({ includeContent: true })).find(row => row.isCloud && row.name === 'pkg-pin')?.content ?? '';
  assert.match(content, /PINNED_V2/);
  assert.equal(getManagedSkillVersions('pkg-pin').length, 2);
});

test('stage 2: uninstall during download aborts the stale publish and keeps the package uninstalled', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  saveAgentConfigs([{ id: 's2-agent', config: { defaultSkills: ['pkg-d'], allowedTools: ['*'] } }]);
  setFetch(async () => new Response(await simpleZip('managed-cmd', 'DOWNLOAD_V1')));
  assert.equal((await installCloud({ name: 'pkg-d', fileHash: 'h1' })).status, 200);
  const packageId = getCloudSkill('pkg-d')!.packageId!;

  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let announce!: () => void;
  const fetchStarted = new Promise<void>(resolve => { announce = resolve; });
  setFetch(async (url) => {
    if (url.endsWith('/v2.zip')) {
      announce();
      await gate;
      return new Response(await simpleZip('managed-cmd', 'STALE_V2'));
    }
    throw new Error('Unexpected fetch: ' + url);
  });
  const pending = installCloud({ name: 'pkg-d', url: 'https://example.test/v2.zip', fileHash: 'h2' });
  await fetchStarted;
  const { del } = await uninstallManaged('pkg-d');
  assert.equal(del.status, 200);
  release();
  const result = await pending;
  assert.equal(result.status, 409);
  assert.equal(getCloudSkill('pkg-d')!.activeVersionId, null);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM cloud_skill_uninstalls WHERE skill_name = ?').pluck().get('pkg-d'), 1);
  assert.equal(getManagedSkillVersions('pkg-d').length, 1);
  const dirs = fs.readdirSync(path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages', packageId));
  assert.equal(dirs.length, 1);
});

test('stage 2: self-contained relative links are accepted while escaping links cannot replace the active version', {
  skip: process.platform === 'win32',
}, async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  saveAgentConfigs([{ id: 's2-agent', config: { defaultSkills: ['pkg-link'], allowedTools: ['*'] } }]);
  const zip = new JSZip();
  const prefix = 'group/nested/';
  zip.file(prefix + 'declaration.md', skillMd('linked-declaration', 'LINKED_BODY'));
  zip.file(prefix + 'SKILL.md', 'declaration.md', { unixPermissions: 0o120777 });
  const data = await zip.generateAsync({ type: 'arraybuffer', platform: 'UNIX' });
  setFetch(async () => new Response(data));
  assert.equal((await installCloud({ name: 'pkg-link', fileHash: 'h1' })).status, 200);
  const root = activeRoot('pkg-link');
  const versionId = getCloudSkill('pkg-link')!.activeVersionId!;
  assert.equal(fs.readlinkSync(path.join(root, 'pkg-link', prefix, 'SKILL.md')), 'declaration.md');
  const snapshot = await resolveSkillSnapshot({ agentIds: ['s2-agent'], purpose: 'query' });
  assert.deepEqual(snapshot.resolveAgent('s2-agent').skills.map(skill => skill.name), ['linked-declaration']);

  zip.file('outside', '../missing', { unixPermissions: 0o120777 });
  const broken = await zip.generateAsync({ type: 'arraybuffer', platform: 'UNIX' });
  setFetch(async () => new Response(broken));
  assert.equal((await installCloud({ name: 'pkg-link', fileHash: 'h2' })).status, 422);
  assert.equal(getCloudSkill('pkg-link')!.activeVersionId, versionId);
  assert.equal(fs.readlinkSync(path.join(root, 'pkg-link', prefix, 'SKILL.md')), 'declaration.md');
  const after = await resolveSkillSnapshot({ agentIds: ['s2-agent'], purpose: 'query' });
  assert.deepEqual(after.resolveAgent('s2-agent').skills.map(skill => skill.name), ['linked-declaration']);
});

test('stage 2: unreferenced versions are never discovered and a missing active version fails closed instead of using a local fallback', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  saveAgentConfigs([{ id: 's2-agent', config: { defaultSkills: ['pkg-x'], allowedTools: ['*'] } }]);
  writeLocalSkill(path.join(os.homedir(), '.agents', 'skills'), 'pkg-x-local', 'managed-cmd', 'LOCAL_NAMESAKE');
  setFetch(async () => new Response(await simpleZip('managed-cmd', 'ACTIVE_V1')));
  assert.equal((await installCloud({ name: 'pkg-x', fileHash: 'h1' })).status, 200);
  const packageId = getCloudSkill('pkg-x')!.packageId!;
  const versionId = getCloudSkill('pkg-x')!.activeVersionId!;
  const packagesDir = path.join(process.env.ZERONE_DATA_DIR!, 'skill-packages', packageId);
  const strayRoot = path.join(packagesDir, 'stray-version', 'root');
  fs.mkdirSync(path.join(strayRoot, 'pkg-x'), { recursive: true });
  fs.writeFileSync(path.join(strayRoot, 'pkg-x', 'SKILL.md'), skillMd('STRAY_SKILL', 'STRAY_BODY'));

  const beforeMissing = await resolveSkillSnapshot({ agentIds: ['s2-agent'], purpose: 'query' });
  assert.deepEqual(beforeMissing.resolveAgent('s2-agent').skills.map(skill => skill.name), ['managed-cmd']);
  assert.equal(beforeMissing.resolveAgent('s2-agent').rows.some(row => row.name === 'STRAY_SKILL'), false);

  const activeRootPath = activeRoot('pkg-x');
  fs.renameSync(activeRootPath, activeRootPath + '.missing');
  const missing = await resolveSkillSnapshot({ agentIds: ['s2-agent'], purpose: 'query' });
  const resolved = missing.resolveAgent('s2-agent');
  assert.equal(resolved.skills.some(skill => skill.name === 'managed-cmd'), false);
  assert.equal(resolved.rows.some(row => row.isCloud && row.name === 'pkg-x' && row.reason === 'missing'), true);
  fs.renameSync(activeRootPath + '.missing', activeRootPath);
  const restored = await resolveSkillSnapshot({ agentIds: ['s2-agent'], purpose: 'query' });
  assert.deepEqual(restored.resolveAgent('s2-agent').skills.map(skill => skill.name), ['managed-cmd']);
  assert.equal(getCloudSkill('pkg-x')!.activeVersionId, versionId);
});

test('stage 2 regression P1-1: broken local skill in ~/.agents/skills never blocks managed publish', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  writeLocalSkill(path.join(os.homedir(), '.agents', 'skills'), 'unrelated-broken', 'broken');
  fs.writeFileSync(path.join(os.homedir(), '.agents', 'skills', 'unrelated-broken', 'SKILL.md'), '---\nname: [\n---\n');
  setFetch(async () => new Response(await simpleZip('valid-managed', 'VALID_BODY')));

  const res = await installCloud({ name: 'pkg-valid', fileHash: 'h1' });
  assert.equal(res.status, 200);
  assert.ok(getActiveManagedSkill('pkg-valid'));
});

test('stage 2 regression P1-2 & P2-2: missing active managed root remains previewable, uninstallable, and visible in lists', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  saveAgentConfigs([{ id: 's2-agent', config: { defaultSkills: ['pkg-deadlock'], allowedTools: ['*'] } }]);
  writeLocalSkill(path.join(os.homedir(), '.agents', 'skills'), 'local-fallback', 'managed-cmd', 'LOCAL_OK');
  setFetch(async () => new Response(await simpleZip('managed-cmd', 'DEADLOCK_V1')));
  assert.equal((await installCloud({ name: 'pkg-deadlock', fileHash: 'h1' })).status, 200);

  const root = activeRoot('pkg-deadlock');
  fs.rmSync(root, { recursive: true, force: true });

  const statusRes = await resolveInstalledCloudSkills();
  assert.equal(statusRes.installedPackages.some(item => item.name === 'pkg-deadlock'), false);
  const status = statusRes.statusOf(['pkg-deadlock'])[0] as { installed: boolean; missing?: boolean; hash: string | null };
  assert.equal(status.installed, false);
  assert.equal(status.missing, true);
  assert.equal(status.hash, null);

  const listJson = await (await skillsRouteGet(new NextRequest('http://localhost/api/skills?scope=global'))).json() as {
    skills: Array<{ name: string; isCloud: boolean; reason?: string; targetId?: string }>;
  };
  const missingRow = listJson.skills.find(item => item.isCloud && item.name === 'pkg-deadlock');
  assert.ok(missingRow?.targetId);
  assert.equal(missingRow?.reason, 'missing');

  const params = { params: Promise.resolve({ name: 'pkg-deadlock' }) };
  const previewRes = await skillPreview(new NextRequest('http://localhost/api/skills/pkg-deadlock'), params);
  assert.equal(previewRes.status, 200);
  const preview = await previewRes.json() as { targetId: string; managed?: boolean; kind?: string; declarations?: string[] };
  assert.ok(isSkillUninstallPreview(preview));
  assert.equal(preview.managed, true);
  assert.equal(preview.kind, 'managed');
  assert.deepEqual(preview.declarations, ['managed-cmd']);

  const delRes = await skillDelete(
    new NextRequest(`http://localhost/api/skills/pkg-deadlock?targetId=${encodeURIComponent(preview.targetId)}`, { method: 'DELETE' }),
    params,
  );
  assert.equal(delRes.status, 200);
  assert.equal(getCloudSkill('pkg-deadlock')!.activeVersionId, null);

  const after = await resolveSkillSnapshot({ agentIds: ['s2-agent'], purpose: 'query' });
  const localRow = after.resolveAgent('s2-agent').rows.find(row => row.name === 'managed-cmd' && row.effective);
  assert.equal(localRow?.isCloud, false);
});

test('stage 2 regression P1-3: managed DELETE flushes legacy observations, blocks stale TOCTOU targetId, and maps race to 409', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);

  // 1) Legacy observation flush across unrelated managed DELETE
  const legacyDir = path.join(os.homedir(), '.zerone', 'skills', 'legacy-obs-b');
  const firstFile = writeLocalSkill(legacyDir, 'one', 'legacy-obs-first', 'FIRST');
  writeLocalSkill(legacyDir, 'two', 'legacy-obs-second', 'SECOND');
  getDb().prepare("INSERT INTO cloud_skills (skill_name, type) VALUES ('legacy-obs-b', 'expert')").run();
  saveAgentConfigs([{ id: 'obs-agent', config: { defaultSkills: ['legacy-obs-b'], allowedTools: ['*'] } }]);
  getDb().prepare('INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked) VALUES (?, ?, 0, 0)')
    .run('obs-agent', 'legacy-obs-first');
  const observed = await resolveSkillSnapshot({ agentIds: ['obs-agent'], purpose: 'query' });
  assert.equal(observed.resolveAgent('obs-agent').rows.find(r => r.isCloud && r.settingKey === 'cloud:legacy:legacy-obs-b')?.enabled, false);

  setFetch(async () => new Response(await simpleZip('other-cmd', 'OTHER_V1')));
  assert.equal((await installCloud({ name: 'managed-other', fileHash: 'h1' })).status, 200);
  const { del: delOther } = await uninstallManaged('managed-other');
  assert.equal(delOther.status, 200);
  fs.renameSync(firstFile, firstFile + '.away');
  closeDb();
  const afterRestart = await resolveSkillSnapshot({ agentIds: ['obs-agent'], purpose: 'query' });
  assert.equal(afterRestart.resolveAgent('obs-agent').rows.find(r => r.isCloud && r.settingKey === 'cloud:legacy:legacy-obs-b')?.enabled, false);

  // 2) TOCTOU: stale v1 targetId must return 409 and leave v2 active
  setFetch(async () => new Response(await simpleZip('toctou-cmd', 'TOCTOU_V1')));
  assert.equal((await installCloud({ name: 'pkg-toctou', fileHash: 'h1' })).status, 200);
  const params = { params: Promise.resolve({ name: 'pkg-toctou' }) };
  const v1Preview = await (await skillPreview(new NextRequest('http://localhost/api/skills/pkg-toctou'), params)).json() as { targetId: string };
  setFetch(async () => new Response(await simpleZip('toctou-cmd', 'TOCTOU_V2')));
  assert.equal((await installCloud({ name: 'pkg-toctou', fileHash: 'h2' })).status, 200);
  const v2VersionId = getCloudSkill('pkg-toctou')!.activeVersionId!;
  const staleDel = await skillDelete(
    new NextRequest(`http://localhost/api/skills/pkg-toctou?targetId=${encodeURIComponent(v1Preview.targetId)}`, { method: 'DELETE' }),
    params,
  );
  assert.equal(staleDel.status, 409);
  assert.equal(getCloudSkill('pkg-toctou')!.activeVersionId, v2VersionId);

  // 3) Concurrent double DELETE returns [200, 409], never 500
  const v2Preview = await (await skillPreview(new NextRequest('http://localhost/api/skills/pkg-toctou'), params)).json() as { targetId: string };
  const delUrl = `http://localhost/api/skills/pkg-toctou?targetId=${encodeURIComponent(v2Preview.targetId)}`;
  const [r1, r2] = await Promise.all([
    skillDelete(new NextRequest(delUrl, { method: 'DELETE' }), params),
    skillDelete(new NextRequest(delUrl, { method: 'DELETE' }), params),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
});

test('stage 2 regression P1-4 & P2-4: automatic update never pins, restore unpins, same-version is idempotent, repair fixes broken active root, followLatest unpins', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  saveAgentConfigs([{ id: 's2-agent', config: { defaultSkills: ['pkg-ver'], allowedTools: ['*'] } }]);
  const v1Zip = await simpleZip('ver-cmd', 'VER_1');
  const v2Zip = await simpleZip('ver-cmd', 'VER_2');
  const v3Zip = await simpleZip('ver-cmd', 'VER_3');
  let downloads = 0;
  setFetch(async (url) => {
    if (url.endsWith('/version.json')) {
      return Response.json([
        { version: '3.0.0', file_name: 'v3.zip', file_hash: 'h3' },
        { version: '2.0.0', file_name: 'v2.zip', file_hash: 'h2' },
        { version: '1.0.0', file_name: 'v1.zip', file_hash: 'h1' },
      ]);
    }
    downloads++;
    if (url.endsWith('/v1.zip')) return new Response(v1Zip);
    if (url.endsWith('/v2.zip')) return new Response(v2Zip);
    return new Response(v3Zip);
  });

  const params = { params: Promise.resolve({ name: 'pkg-ver' }) };
  // Automatic install via /versions must NOT pin version_choice
  assert.equal((await versionsPost(new NextRequest('http://localhost/api/skills/pkg-ver/versions', {
    method: 'POST', body: JSON.stringify({ version: '2.0.0', automatic: true }),
  }), params)).status, 200);
  assert.equal(getCloudSkill('pkg-ver')!.versionChoice, null);
  assert.equal((await resolveInstalledCloudSkills()).statusOf(['pkg-ver'])[0].pinnedVersion, null);

  // Same-version repeat request is idempotent (skipped: true, no extra download)
  const beforeRepeat = downloads;
  const repeat = await versionsPost(new NextRequest('http://localhost/api/skills/pkg-ver/versions', {
    method: 'POST', body: JSON.stringify({ version: '2.0.0', automatic: true }),
  }), params);
  assert.equal(repeat.status, 200);
  assert.equal((await repeat.json() as { skipped?: boolean }).skipped, true);
  assert.equal(downloads, beforeRepeat);

  // Manual pin 1.0.0 sets versionChoice
  assert.equal((await versionsPost(new NextRequest('http://localhost/api/skills/pkg-ver/versions', {
    method: 'POST', body: JSON.stringify({ version: '1.0.0' }),
  }), params)).status, 200);
  assert.equal(getCloudSkill('pkg-ver')!.versionChoice, '1.0.0');

  // followLatest unpins and installs latest (3.0.0)
  const unpin = await versionsPost(new NextRequest('http://localhost/api/skills/pkg-ver/versions', {
    method: 'POST', body: JSON.stringify({ followLatest: true }),
  }), params);
  assert.equal(unpin.status, 200);
  assert.equal(getCloudSkill('pkg-ver')!.versionChoice, null);
  assert.equal(getActiveManagedSkill('pkg-ver')!.version.version, '3.0.0');

  // Repair: corrupt SKILL.md inside active root, same-hash with repair:true republishes
  const root = activeRoot('pkg-ver');
  fs.writeFileSync(path.join(root, 'pkg-ver', 'SKILL.md'), '---\nname: [\n---\n');
  const repairRes = await installCloud({ name: 'pkg-ver', url: 'https://example.test/v3.zip', fileHash: 'h3', repair: true });
  assert.equal(repairRes.status, 200);
  assert.equal((await repairRes.json() as { skipped?: boolean }).skipped, false);
  const repairedContent = (await resolveSkills({ agentId: 's2-agent', includeContent: true }))
    .find(row => row.isCloud && row.name === 'pkg-ver')?.content ?? '';
  assert.match(repairedContent, /VER_3/);

  // Pin 1.0.0 -> uninstall -> restore latest without version param clears versionChoice
  assert.equal((await versionsPost(new NextRequest('http://localhost/api/skills/pkg-ver/versions', {
    method: 'POST', body: JSON.stringify({ version: '1.0.0' }),
  }), params)).status, 200);
  assert.equal((await uninstallManaged('pkg-ver')).del.status, 200);
  assert.equal((await installCloud({ name: 'pkg-ver', url: 'https://example.test/v3.zip', fileHash: 'h3', restoreAgentId: 's2-agent' })).status, 200);
  assert.equal(getCloudSkill('pkg-ver')!.versionChoice, null);
  assert.equal(getActiveManagedSkill('pkg-ver')!.version.version, null);
});

test('stage 2 regression P1-5: personal same-named directory in ~/.zerone/skills never blocks managed install or update', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  const zeroneDir = path.join(os.homedir(), '.zerone', 'skills');

  // Fresh managed install coexisting with unregistered personal dir
  const freshPersonal = writeLocalSkill(zeroneDir, 'pkg-fresh', 'personal-fresh', 'PERSONAL_FRESH');
  setFetch(async () => new Response(await simpleZip('managed-fresh', 'MANAGED_FRESH')));
  assert.equal((await installCloud({ name: 'pkg-fresh', fileHash: 'h1' })).status, 200);
  assert.ok(getActiveManagedSkill('pkg-fresh'));
  assert.match(fs.readFileSync(freshPersonal, 'utf8'), /PERSONAL_FRESH/);

  // Update managed package after user creates same-named dir in ~/.zerone/skills
  setFetch(async () => new Response(await simpleZip('managed-coexist', 'COEXIST_V1')));
  assert.equal((await installCloud({ name: 'pkg-coexist', fileHash: 'h1' })).status, 200);
  const coexistPersonal = writeLocalSkill(zeroneDir, 'pkg-coexist', 'personal-coexist', 'PERSONAL_COEXIST');
  setFetch(async () => new Response(await simpleZip('managed-coexist', 'COEXIST_V2')));
  assert.equal((await installCloud({ name: 'pkg-coexist', fileHash: 'h2' })).status, 200);
  assert.match(fs.readFileSync(coexistPersonal, 'utf8'), /PERSONAL_COEXIST/);
});

test('stage 2 regression P2-1 & #289 carry-over P2: marker-only status stays installed and replaced legacy dir hides third-party version', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);

  // P2-1: marker-only historical install without DB row
  const markerFile = writeLocalSkill(path.join(os.homedir(), '.zerone', 'skills'), 'marker-only', 'marker-cmd');
  fs.writeFileSync(path.join(path.dirname(markerFile), '.version'), '1.2.3');
  const markerStatus = (await resolveInstalledCloudSkills()).statusOf(['marker-only'])[0];
  assert.equal(markerStatus.installed, true);
  assert.equal(markerStatus.version, '1.2.3');

  // #289 carry-over P2: replaced legacy dir must not leak .version from GET /versions
  upsertCloudSkill('replaced-ver-route', null, 'expert', JSON.stringify(['cloud', 'replaced-ver-route', '0', '999999999', '0']));
  const replacedFile = writeLocalSkill(path.join(os.homedir(), '.zerone', 'skills'), 'replaced-ver-route', 'third-party');
  fs.writeFileSync(path.join(path.dirname(replacedFile), '.version'), '9.9.9');
  setFetch(async () => Response.json([{ version: '10.0.0', file_name: 'v10.zip' }]));
  const verRes = await versionsGet(
    new NextRequest('http://localhost/api/skills/replaced-ver-route/versions'),
    { params: Promise.resolve({ name: 'replaced-ver-route' }) },
  );
  assert.equal(verRes.status, 200);
  const verJson = await verRes.json() as { currentVersion: string | null };
  assert.equal(verJson.currentVersion, null);
});

test('stage 2 regression P2-5 & P3-1: deployment binding clears managed tables and portableSkillLinks rejects link to parent root', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  setFetch(async () => new Response(await simpleZip('bind-cmd', 'BIND_V1')));
  assert.equal((await installCloud({ name: 'pkg-bind', fileHash: 'h1' })).status, 200);
  getDb().prepare("INSERT OR REPLACE INTO cloud_skill_uninstalls (skill_name, legacy_package, target_id) VALUES ('pkg-old', 0, NULL)").run();
  assert.equal(ensureDeploymentBinding(getDb(), { deploymentId: 'other-deploy', configFingerprint: 'c'.repeat(64) }), true);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM cloud_skills').pluck().get(), 0);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM cloud_skill_versions').pluck().get(), 0);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM cloud_skill_uninstalls').pluck().get(), 0);

  if (process.platform !== 'win32') {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's2-link-parent-'));
    try {
      const pkgDir = path.join(tmp, 'my-pkg');
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.symlinkSync('..', path.join(pkgDir, 'escape-parent'));
      assert.equal(portableSkillLinks(pkgDir), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('stage 2 regression R2-1: explicitly pinning the active unpinned version writes version_choice', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  const v2Zip = await simpleZip('pin-active-cmd', 'PIN_ACTIVE_V2');
  const v3Zip = await simpleZip('pin-active-cmd', 'PIN_ACTIVE_V3');
  let downloads = 0;
  setFetch(async (url) => {
    if (url.endsWith('/version.json')) {
      return Response.json([
        { version: '2.0.0', file_name: 'v2.zip', file_hash: 'h2' },
        { version: '3.0.0', file_name: 'v3.zip', file_hash: 'h3' },
      ]);
    }
    downloads++;
    return new Response(url.endsWith('/v3.zip') ? v3Zip : v2Zip);
  });
  const params = { params: Promise.resolve({ name: 'pkg-pin-active' }) };
  // Install 2.0.0 unpinned (followLatest / automatic)
  assert.equal((await versionsPost(new NextRequest('http://localhost/api/skills/pkg-pin-active/versions', {
    method: 'POST', body: JSON.stringify({ version: '2.0.0', automatic: true }),
  }), params)).status, 200);
  assert.equal(getCloudSkill('pkg-pin-active')!.versionChoice, null);
  const beforePin = downloads;

  // Manually pin the already-active 2.0.0 without re-downloading
  const pinRes = await versionsPost(new NextRequest('http://localhost/api/skills/pkg-pin-active/versions', {
    method: 'POST', body: JSON.stringify({ version: '2.0.0' }),
  }), params);
  assert.equal(pinRes.status, 200);
  const pinJson = await pinRes.json() as { skipped?: boolean };
  assert.equal(pinJson.skipped, false);
  assert.equal(downloads, beforePin);
  assert.equal(getCloudSkill('pkg-pin-active')!.versionChoice, '2.0.0');

  // Automatic update to 3.0.0 must now be skipped because 2.0.0 is pinned
  const autoRes = await versionsPost(new NextRequest('http://localhost/api/skills/pkg-pin-active/versions', {
    method: 'POST', body: JSON.stringify({ version: '3.0.0', automatic: true }),
  }), params);
  assert.equal(autoRes.status, 200);
  assert.equal((await autoRes.json() as { skipped?: boolean }).skipped, true);
  assert.equal(getActiveManagedSkill('pkg-pin-active')!.version.version, '2.0.0');
});

test('stage 2 regression R2-2: missing managed package coexisting with same-named local skill stays visible and uninstallable', async t => {
  resetWorkspace();
  const setFetch = mockFetch(t);
  saveAgentConfigs([{ id: 's2-agent', config: { defaultSkills: ['same-name'], allowedTools: ['*'] } }]);
  writeLocalSkill(path.join(os.homedir(), '.agents', 'skills'), 'same-name', 'same-name', 'LOCAL_SAME_NAME');
  setFetch(async () => new Response(await simpleZip('same-name', 'MANAGED_SAME_NAME')));
  assert.equal((await installCloud({ name: 'same-name', fileHash: 'h1' })).status, 200);

  fs.rmSync(activeRoot('same-name'), { recursive: true, force: true });

  const listJson = await (await skillsRouteGet(new NextRequest('http://localhost/api/skills?scope=global'))).json() as {
    skills: Array<{ name: string; isCloud: boolean; source?: string; reason?: string; targetId?: string }>;
  };
  const missingRow = listJson.skills.find(item => item.isCloud && item.name === 'same-name');
  assert.ok(missingRow?.targetId);
  assert.equal(missingRow?.reason, 'missing');

  // Still fails closed (does not silently fall back to local while managed row exists)
  const before = await resolveSkillSnapshot({ agentIds: ['s2-agent'], purpose: 'query' });
  assert.equal(before.resolveAgent('s2-agent').skills.some(skill => skill.name === 'same-name'), false);

  // Uninstall by exact managed targetId releases local fallback
  const params = { params: Promise.resolve({ name: 'same-name' }) };
  const delRes = await skillDelete(
    new NextRequest(`http://localhost/api/skills/same-name?targetId=${encodeURIComponent(missingRow!.targetId!)}`, { method: 'DELETE' }),
    params,
  );
  assert.equal(delRes.status, 200);
  const after = await resolveSkillSnapshot({ agentIds: ['s2-agent'], purpose: 'query' });
  const localRow = after.resolveAgent('s2-agent').rows.find(row => row.name === 'same-name' && row.effective);
  assert.equal(localRow?.isCloud, false);
});
