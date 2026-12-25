import { NextResponse } from "next/server";
import fs from "fs";
import { createHash } from "node:crypto";
import path from "path";
import os from "os";
import {
  clearObservedLegacyDeclarations, cloudSkillSettingKey, flushObservedLegacyDeclarations, preserveLegacyDisables,
  getAgentConfig, getCloudSkill, getDb, registerLegacyVersion, restoreCloudSkillPreferences, upsertCloudSkill,
  wasCloudSkillUninstalled,
} from "@/lib/db";
import { cloudDirectoryState, readSkillVersion, skillTargetId } from "@/lib/skill-installation";
import { getZeroneSkillsDir } from "@/lib/skill-scanner";
import { publishManagedCloudPackage, type InstallCloudBody } from "@/lib/managed-skill-publisher";

import { discoverZeronePackages, stagedManifest } from "@/lib/skill-discovery";

// Do not follow links while checking whether a download raced a local edit.
function directorySnapshot(root: string) {
  const hash = createHash("sha256");
  const declarationFiles = new Set<string>();
  let hasFiles = false;
  function visit(dir: string) {
    for (const entry of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, entry);
      const stat = fs.lstatSync(file, { bigint: true });
      hash.update(JSON.stringify([path.relative(root, file), String(stat.ino), String(stat.size),
        String(stat.mtimeNs), String(stat.ctimeNs)]));
      if (stat.isDirectory()) visit(file);
      else {
        hasFiles = true;
        if (entry.toLowerCase() === "skill.md") declarationFiles.add(path.resolve(file));
      }
    }
  }
  visit(root);
  return { hasFiles, declarationFiles, fingerprint: hash.digest("hex") };
}

// A published link must remain valid without the extraction directory.
function portableLinks(root: string, dir = root): boolean {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory() && !portableLinks(root, file)) return false;
    if (!entry.isSymbolicLink()) continue;
    const target = fs.readlinkSync(file);
    if (path.isAbsolute(target)) return false;
    try {
      for (const resolved of [path.resolve(dir, target), fs.realpathSync(file)]) {
        const relative = path.relative(root, resolved);
        if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

async function preparePackage(tmpDir: string, name: string, zipBuffer: Buffer, version?: string) {
  const archive = path.join(tmpDir, "package.zip");
  const extracted = path.join(tmpDir, "extracted");
  fs.mkdirSync(extracted);
  fs.writeFileSync(archive, zipBuffer);
  const extractZip = (await import("extract-zip")).default;
  await extractZip(archive, { dir: extracted });
  const entries = fs.readdirSync(extracted, { withFileTypes: true }).filter(entry => !entry.name.startsWith("."));
  const wrapper = entries.length === 1 && entries[0].isDirectory() ? path.join(extracted, entries[0].name) : undefined;
  const source = wrapper && fs.existsSync(path.join(wrapper, "SKILL.md")) ? wrapper : extracted;
  const prepared = path.join(tmpDir, ".agents", "skills", name);
  fs.mkdirSync(path.dirname(prepared), { recursive: true });
  // errorOnExist requires a fresh destination even for the root directory.
  fs.cpSync(source, prepared, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true });
  if (version) {
    const marker = path.join(prepared, ".version");
    fs.rmSync(marker, { force: true });
    fs.writeFileSync(marker, version, { flag: "wx" });
  }
  if (!portableLinks(fs.realpathSync(prepared))) return null;
  const manifest = await stagedManifest(tmpDir);
  if (!manifest) return null;
  const nextId = skillTargetId({ dir: prepared, source: "cloud" });
  if (!nextId || !fs.lstatSync(prepared).isDirectory()) throw new Error("Invalid package directory");
  return { prepared, nextId, ...manifest };
}

// The filesystem switch participates in the SQLite transaction. Rollback
// only moves directories whose identities still match this operation.
function directorySwitch(dir: string, prepared: string, backup: string, nextId: string, updateId?: string) {
  let movedOld = false;
  let published = false;
  return {
    publish() {
      if (updateId) {
        fs.renameSync(dir, backup);
        movedOld = true;
        if (skillTargetId({ dir: backup, source: "cloud" }) !== updateId) {
          throw new Error("Skill directory changed during update");
        }
      }
      fs.renameSync(prepared, dir);
      published = true;
    },
    rollback() {
      if (published && skillTargetId({ dir, source: "cloud" }) === nextId) {
        fs.renameSync(dir, prepared);
      }
      if (movedOld && !fs.lstatSync(dir, { throwIfNoEntry: false })) {
        fs.renameSync(backup, dir);
      }
    },
  };
}

export async function installCloudPackage(body: InstallCloudBody, version?: string) {
  const name = body?.name;
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[/\\]/.test(name) || !body.url) {
    return NextResponse.json({ error: 'Invalid skill name or URL' }, { status: 400 });
  }
  const existing = getCloudSkill(name);
  const legacyDir = fs.lstatSync(path.join(getZeroneSkillsDir(), name), { throwIfNoEntry: false });
  const legacyUninstall = !!getDb().prepare(`
    SELECT 1 FROM cloud_skill_uninstalls
    WHERE skill_name = ? AND (legacy_package = 1 OR target_id IS NOT NULL)
  `).get(name);
  const useManaged = !(existing && !existing.packageId) && !legacyDir && !readSkillVersion(name) && !legacyUninstall;
  if (useManaged) return publishManagedCloudPackage(body, version);
  return installLegacyCloudPackage(body, version);
}

async function installLegacyCloudPackage(body: InstallCloudBody, version?: string) {
  try {
    const { name, url, fileHash, type, restoreAgentId } = body;

    if (typeof name !== "string" || !name || name === "." || name === ".." || /[/\\]/.test(name) || !url) {
      return NextResponse.json(
        { error: "Invalid skill name or URL" },
        { status: 400 }
      );
    }

    const skipAutomatic = () => (body.automatic || body.updateOnly) && wasCloudSkillUninstalled(name);
    const skipped = () => NextResponse.json({ success: true, skillName: name, skipped: true });
    if (skipAutomatic()) return skipped();

    const skillsDir = path.join(os.homedir(), ".zerone", "skills");
    const skillDir = path.join(skillsDir, name);

    const conflict = () => NextResponse.json({ error: "Skill directory is occupied or changed" }, { status: 409 });
    const existing = getCloudSkill(name);
    const restoring = wasCloudSkillUninstalled(name);
    const validRestore = () => {
      if (restoreAgentId === undefined) return true;
      if (!restoring || body.automatic || typeof restoreAgentId !== "string" || !restoreAgentId) return false;
      const defaults = getAgentConfig(restoreAgentId)?.config.defaultSkills;
      return Array.isArray(defaults) && defaults.includes(name);
    };
    const invalidAgent = () => NextResponse.json({ error: "Invalid restore agent" }, { status: 400 });
    if (!validRestore()) return invalidAgent();

    // A restore or a new installation may only create a directory. Updates
    // must still own the same directory and DB record after the download.
    const target = { dir: skillDir, source: "cloud" } as const;
    const initial = fs.lstatSync(skillDir, { throwIfNoEntry: false });
    if (initial && (restoring || !initial.isDirectory())) return conflict();
    const updateId = initial && skillTargetId(target);
    const backupRoot = path.join(path.dirname(skillsDir), "skill-backups");
    const legacy = initial && (existing ? cloudDirectoryState(existing) === "legacy" : !!readSkillVersion(name));
    if (initial && (!updateId || (!legacy && existing?.installationId !== updateId))) return conflict();

    const snapshot = updateId ? directorySnapshot(skillDir) : undefined;
    const sameHash = !version && fileHash && existing?.fileHash === fileHash;
    const discovered = updateId && !legacy ? await discoverZeronePackages() : undefined;
    const usable = discovered?.has(name);
    if (sameHash && usable && skillTargetId(target) === updateId) return skipped();

    // Never discard drafts in an apparently broken installation. Only an
    // empty tree can be repaired unattended. Confirmations bind to its contents.
    const needsBackup = legacy || (!usable && snapshot?.hasFiles);
    const confirmation = needsBackup && updateId && snapshot
      ? JSON.stringify([updateId, snapshot.fingerprint]) : undefined;
    if (body.legacyTargetId !== undefined && (body.automatic || body.legacyTargetId !== confirmation)) {
      return conflict();
    }
    if (confirmation && !body.legacyTargetId) {
      if (body.automatic) return conflict();
      return NextResponse.json({ legacyTargetId: confirmation, directory: skillDir, backupRoot }, { status: 409 });
    }

    const needsMigration = existing ? existing.legacyPackage || existing.settingKey === name : legacy;
    const old = updateId && needsMigration ? (discovered ?? await discoverZeronePackages()).get(name) : undefined;
    const oldNames = [...old?.names ?? []].filter(alias => alias !== name);
    // One successful declaration can hide a parse failure in a sibling file.
    const complete = !!old && !!snapshot && snapshot.declarationFiles.size === old.locations.size
      && [...snapshot.declarationFiles].every(file => old.locations.has(file));

    // Download zip from CDN URL
    const zipRes = await fetch(url);
    if (!zipRes.ok) {
      return NextResponse.json(
        { error: `Failed to download skill from ${url}` },
        { status: 502 }
      );
    }
    const zipBuffer = Buffer.from(await zipRes.arrayBuffer());

    if (!fs.existsSync(skillsDir)) fs.mkdirSync(skillsDir, { recursive: true });

    // Same volume as skills, outside SDK discovery. Keep the backup until COMMIT.
    const tmpDir = fs.mkdtempSync(path.join(path.dirname(skillsDir), ".skill-install-"));
    let committed = false;
    let legacyBackupDir: string | undefined;
    try {
      const staged = await preparePackage(tmpDir, name, zipBuffer, version);
      if (!staged) return NextResponse.json({ error: "No valid skill declaration" }, { status: 422 });
      const { prepared, nextId } = staged;
      if (needsBackup) {
        fs.mkdirSync(backupRoot, { recursive: true });
        legacyBackupDir = fs.mkdtempSync(path.join(backupRoot, "previous-"));
      }
      const backup = path.join(legacyBackupDir ?? path.join(tmpDir, "previous"), name);
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      const swap = directorySwitch(skillDir, prepared, backup, nextId, updateId);
      try {
        let clearedLegacyTarget = false;
        const response = getDb().transaction(() => {
          if (skipAutomatic()) return skipped();
          if (!validRestore()) return invalidAgent();
          const current = getCloudSkill(name);
          if (restoring !== wasCloudSkillUninstalled(name)
            || existing?.settingKey !== current?.settingKey
            || existing?.installationId !== current?.installationId) return conflict();
          if (updateId ? skillTargetId(target) !== updateId : fs.lstatSync(skillDir, { throwIfNoEntry: false })) {
            return conflict();
          }

          if (snapshot && directorySnapshot(skillDir).fingerprint !== snapshot.fingerprint) return conflict();

          // Every committed install/update preserves all observed legacy
          // declarations before replacing skill rows. Rollback keeps the
          // in-memory observations because flush does not clear them.
          flushObservedLegacyDeclarations();

          // Complete all fallible SQL writes before publishing any files.
          if (needsMigration && updateId) {
            const key = current ? cloudSkillSettingKey(current) : registerLegacyVersion(name, updateId, complete);
            if (key) {
              // A registered package already has a switch. Only marker installs
              // need to import the bare package name as well as its declarations.
              const names = current ? oldNames : [name, ...oldNames];
              preserveLegacyDisables(key, names, {
                targetId: updateId,
                names: complete ? names : [...names, ...staged.declarations],
              });
              clearedLegacyTarget = true;
            }
          }
          upsertCloudSkill(name, fileHash ?? null, type ?? null, nextId, staged.commands);
          if (!body.automatic) restoreCloudSkillPreferences(name, restoreAgentId, staged.declarations);
          swap.publish();
          return NextResponse.json({ success: true, skillName: name, version, skipped: false, backup: needsBackup ? backup : undefined });
        }).immediate();
        committed = true;
        if (clearedLegacyTarget && updateId) clearObservedLegacyDeclarations(getDb(), updateId);
        return response;
      } catch (error) {
        swap.rollback();
        throw error;
      }
    } finally {
      // A failed rollback may have left the only copy in the staging area.
      const pendingBackup = path.join(tmpDir, "previous", name);
      if (committed || !fs.lstatSync(pendingBackup, { throwIfNoEntry: false })) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
      // Never recursively remove a legacy backup, even on cancellation.
      if (legacyBackupDir && !fs.readdirSync(legacyBackupDir).length) fs.rmdirSync(legacyBackupDir);
    }
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to install cloud skill",
      },
      { status: 500 }
    );
  }
}
