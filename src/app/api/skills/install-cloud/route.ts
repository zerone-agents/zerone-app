import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";
import { upsertCloudSkill, getCloudSkill, getDb, clearCloudSkillUninstall, wasCloudSkillUninstalled } from "@/lib/db";

interface InstallCloudBody {
  name: string;
  url: string;
  fileHash?: string;
  type?: string;
  automatic?: boolean;
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as InstallCloudBody;
    const { name, url, fileHash, type } = body;

    if (!name || !url) {
      return NextResponse.json(
        { error: "name and url are required" },
        { status: 400 }
      );
    }

    const skipAutomatic = () => body.automatic === true && wasCloudSkillUninstalled(name);
    const skipped = () => NextResponse.json({ success: true, skillName: name, skipped: true });
    if (skipAutomatic()) return skipped();

    const skillsDir = path.join(os.homedir(), ".zerone", "skills");
    const skillDir = path.join(skillsDir, name);

    // Older uninstallers could leave a matching hash without an installation.
    if (fileHash) {
      const existing = getCloudSkill(name);
      if (existing?.fileHash === fileHash && fs.existsSync(skillDir)) {
        if (!body.automatic) clearCloudSkillUninstall(name);
        return skipped();
      }
    }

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

    const tmpDir = path.join(
      os.tmpdir(),
      `zerone-cloud-skill-${name}-${Date.now()}`
    );
    const tmpZipPath = path.join(tmpDir, path.basename(url));
    const tmpExtractDir = path.join(tmpDir, "extracted");

    try {
      fs.mkdirSync(tmpExtractDir, { recursive: true });
      fs.writeFileSync(tmpZipPath, zipBuffer);

      const extractZip = (await import("extract-zip")).default;
      await extractZip(tmpZipPath, { dir: tmpExtractDir });

      // A user may have removed this package while the update was downloading.
      if (skipAutomatic()) return skipped();
      if (fs.existsSync(skillDir)) {
        fs.rmSync(skillDir, { recursive: true, force: true });
      }
      fs.mkdirSync(skillDir, { recursive: true });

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
      fs.cpSync(sourceDir, skillDir, { recursive: true });

      getDb().transaction(() => {
        upsertCloudSkill(name, fileHash ?? null, type ?? null);
        if (!body.automatic) clearCloudSkillUninstall(name);
      })();

      return NextResponse.json({
        success: true,
        skillName: name,
        skipped: false,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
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
