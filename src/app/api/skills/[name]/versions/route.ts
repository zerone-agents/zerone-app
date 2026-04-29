import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";

const VERSIONS_BASE_URL = "https://cos.yioneai.cn/expert-skills";

interface VersionEntry {
  file_name: string;
  version: string;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ name: string }> }
) {
  try {
    const { name: skillName } = await params;

    let currentVersion: string | null = null;
    const versionFile = path.join(os.homedir(), ".yione", "skills", skillName, ".version");
    if (fs.existsSync(versionFile)) {
      currentVersion = fs.readFileSync(versionFile, "utf-8").trim() || null;
    }

    const res = await fetch(`${VERSIONS_BASE_URL}/${skillName}/version.json`);
    if (!res.ok) {
      return NextResponse.json(
        { error: `No versions found for ${skillName}` },
        { status: 404 }
      );
    }

    const versions = (await res.json()) as VersionEntry[];
    const latestVersion = versions.length > 0 ? versions[0].version : null;
    const hasUpdate = currentVersion && latestVersion && currentVersion !== latestVersion;

    return NextResponse.json({
      skillName,
      currentVersion,
      latestVersion,
      hasUpdate: !!hasUpdate,
      versions,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to fetch versions" },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ name: string }> }
) {
  try {
    const { name: skillName } = await params;
    const body = await request.json();
    const { version } = body as { version: string };
    if (!version) {
      return NextResponse.json({ error: "version is required" }, { status: 400 });
    }

    const versionUrl = `https://cos.yioneai.cn/expert-skills/${skillName}/version.json`;
    const versionRes = await fetch(versionUrl);
    if (!versionRes.ok) {
      return NextResponse.json({ error: "Failed to fetch version list" }, { status: 502 });
    }
    const versions = (await versionRes.json()) as VersionEntry[];
    const target = versions.find(v => v.version === version);
    if (!target) {
      return NextResponse.json({ error: `Version ${version} not found` }, { status: 404 });
    }

    const zipUrl = `https://cos.yioneai.cn/expert-skills/${skillName}/${target.file_name}`;
    const zipRes = await fetch(zipUrl);
    if (!zipRes.ok) {
      return NextResponse.json({ error: `Failed to download ${target.file_name}` }, { status: 502 });
    }
    const zipBuffer = Buffer.from(await zipRes.arrayBuffer());

    const skillsDir = path.join(os.homedir(), ".yione", "skills");
    if (!fs.existsSync(skillsDir)) fs.mkdirSync(skillsDir, { recursive: true });

    const skillDir = path.join(skillsDir, skillName);
    const tmpDir = path.join(os.tmpdir(), `yione-skill-install-${skillName}-${Date.now()}`);
    const tmpZipPath = path.join(tmpDir, target.file_name);
    const tmpExtractDir = path.join(tmpDir, "extracted");

    try {
      fs.mkdirSync(tmpExtractDir, { recursive: true });
      fs.writeFileSync(tmpZipPath, zipBuffer);

      const extractZip = (await import("extract-zip")).default;
      await extractZip(tmpZipPath, { dir: tmpExtractDir });

      if (fs.existsSync(skillDir)) {
        fs.rmSync(skillDir, { recursive: true, force: true });
      }
      fs.mkdirSync(skillDir, { recursive: true });

      const extractedEntries = fs.readdirSync(tmpExtractDir);
      const versionDir = extractedEntries.find(e => {
        const p = path.join(tmpExtractDir, e);
        return fs.statSync(p).isDirectory() && !e.startsWith(".") && fs.existsSync(path.join(p, "SKILL.md"));
      });

      const sourceDir = versionDir ? path.join(tmpExtractDir, versionDir) : tmpExtractDir;
      fs.cpSync(sourceDir, skillDir, { recursive: true });
      fs.writeFileSync(path.join(skillDir, ".version"), version);

      return NextResponse.json({ success: true, skillName, version });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to install version" },
      { status: 500 }
    );
  }
}
