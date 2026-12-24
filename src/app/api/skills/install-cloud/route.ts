import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";
import {
  getAgentConfig, getCloudSkill, getDb, restoreCloudSkillPreferences,
  upsertCloudSkill, wasCloudSkillUninstalled,
} from "@/lib/db";
import { skillTargetId } from "@/lib/skill-installation";

interface InstallCloudBody {
  name: string;
  url: string;
  fileHash?: string;
  type?: string;
  automatic?: boolean;
  restoreAgentId?: string;
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as InstallCloudBody;
    const { name, url, fileHash, type, restoreAgentId } = body;

    if (typeof name !== "string" || !name || name === "." || name === ".." || /[/\\]/.test(name) || !url) {
      return NextResponse.json(
        { error: "Invalid skill name or URL" },
        { status: 400 }
      );
    }

    const skipAutomatic = () => body.automatic === true && wasCloudSkillUninstalled(name);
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
    if (initial && (restoring || !existing || !initial.isDirectory())) return conflict();
    const updateId = initial && skillTargetId(target);
    // Legacy metadata alone cannot prove the current directory belongs to us.
    if (initial && (!updateId || existing?.installationId !== updateId)) return conflict();
    if (updateId && fileHash && existing?.fileHash === fileHash) return skipped();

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
    let preserveBackup = false;
    const tmpZipPath = path.join(tmpDir, "package.zip");
    const tmpExtractDir = path.join(tmpDir, "extracted");

    try {
      fs.mkdirSync(tmpExtractDir, { recursive: true });
      fs.writeFileSync(tmpZipPath, zipBuffer);

      const extractZip = (await import("extract-zip")).default;
      await extractZip(tmpZipPath, { dir: tmpExtractDir });

      const extractedEntries = fs.readdirSync(tmpExtractDir);
      const versionDir = extractedEntries.find((e) => {
        const p = path.join(tmpExtractDir, e);
        return (
          fs.statSync(p).isDirectory() &&
          !e.startsWith(".") &&
          fs.existsSync(path.join(p, "SKILL.md"))
        );
      });

      const sourceDir = versionDir
        ? path.join(tmpExtractDir, versionDir)
        : tmpExtractDir;
      const prepared = path.join(tmpDir, "next", name);
      const backup = path.join(tmpDir, "previous", name);
      fs.mkdirSync(path.dirname(prepared));
      fs.mkdirSync(path.dirname(backup));
      // Copy into a fresh path. Newer Node versions reject an existing root
      // when errorOnExist is set, even if that directory is empty.
      fs.cpSync(sourceDir, prepared, { recursive: true, force: false, errorOnExist: true });
      const nextId = skillTargetId({ dir: prepared, source: "cloud" });
      if (!nextId || !fs.lstatSync(prepared).isDirectory()) throw new Error("Invalid package directory");

      let published = false;
      try {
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

          // Complete all fallible SQL writes before publishing any files.
          upsertCloudSkill(name, fileHash ?? null, type ?? null, nextId);
          if (!body.automatic) restoreCloudSkillPreferences(name, restoreAgentId);
          if (updateId) {
            fs.renameSync(skillDir, backup);
            preserveBackup = true;
            if (skillTargetId({ dir: backup, source: "cloud" }) !== updateId) {
              throw new Error("Skill directory changed during update");
            }
          }
          fs.renameSync(prepared, skillDir);
          published = true;
          return NextResponse.json({ success: true, skillName: name, skipped: false });
        }).immediate();
        preserveBackup = false;
        return response;
      } catch (error) {
        // A failed SQLite commit must not leave an untracked expert visible.
        // Never roll back over a directory another process put in its place.
        if (published && skillTargetId(target) === nextId) fs.renameSync(skillDir, prepared);
        if (preserveBackup && !fs.lstatSync(skillDir, { throwIfNoEntry: false })) {
          fs.renameSync(backup, skillDir);
          preserveBackup = false;
        }
        throw error;
      }
    } finally {
      if (!preserveBackup) fs.rmSync(tmpDir, { recursive: true, force: true });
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
