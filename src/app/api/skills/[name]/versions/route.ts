import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";

import { installCloudPackage } from '@/lib/cloud-skill-installer';
import { getCloudSkill } from '@/lib/db/cloud-skills';
import { CDN } from '@/lib/cdn';

const VERSIONS_BASE_URL = CDN.EXPERT_SKILLS;

interface VersionEntry {
  file_name: string;
  file_hash?: string;
  version: string;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ name: string }> }
) {
  try {
    const { name: skillName } = await params;

    let currentVersion: string | null = null;
    const versionFile = path.join(os.homedir(), ".zerone", "skills", skillName, ".version");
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
    if (typeof version !== "string" || !version) {
      return NextResponse.json({ error: "version is required" }, { status: 400 });
    }

    const versionUrl = `${VERSIONS_BASE_URL}/${skillName}/version.json`;
    const versionRes = await fetch(versionUrl);
    if (!versionRes.ok) {
      return NextResponse.json({ error: "Failed to fetch version list" }, { status: 502 });
    }
    const versions = (await versionRes.json()) as VersionEntry[];
    const target = versions.find(v => v.version === version);
    if (!target) {
      return NextResponse.json({ error: `Version ${version} not found` }, { status: 404 });
    }

    return await installCloudPackage({
      name: skillName,
      url: `${VERSIONS_BASE_URL}/${skillName}/${target.file_name}`,
      type: getCloudSkill(skillName)?.type ?? "expert",
      fileHash: target.file_hash,
      legacyTargetId: body.legacyTargetId,
    }, version);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to install version" },
      { status: 500 }
    );
  }
}
