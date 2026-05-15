import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";

interface InstallCloudBody {
  name: string;
  url: string;
  fileHash?: string;
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as InstallCloudBody;
    const { name, url, fileHash } = body;

    if (!name || !url) {
      return NextResponse.json(
        { error: "name and url are required" },
        { status: 400 }
      );
    }

    const skillsDir = path.join(os.homedir(), ".yione", "skills");
    const skillDir = path.join(skillsDir, name);

    // Skip if already installed with matching hash
    if (fileHash) {
      const hashFile = path.join(skillDir, ".hash");
      if (fs.existsSync(hashFile)) {
        const existingHash = fs.readFileSync(hashFile, "utf-8").trim();
        if (existingHash === fileHash) {
          return NextResponse.json({
            success: true,
            skillName: name,
            skipped: true,
          });
        }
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
      `yione-cloud-skill-${name}-${Date.now()}`
    );
    const tmpZipPath = path.join(tmpDir, path.basename(url));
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

      // Find the directory containing SKILL.md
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

      // Write hash file for cloud skill provenance
      if (fileHash) {
        fs.writeFileSync(path.join(skillDir, ".hash"), fileHash);
      }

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
