import { NextRequest, NextResponse } from "next/server";
import { isCloudDirectory, readSkillVersion } from "@/lib/skill-installation";
import { installCloudPackage } from '@/lib/cloud-skill-installer';
import { getActiveManagedSkill, getCloudSkill, isManagedCloudSkill } from '@/lib/db';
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

    const record = getCloudSkill(skillName);
    const managed = isManagedCloudSkill(record) ? getActiveManagedSkill(skillName) : null;
    const currentVersion = isManagedCloudSkill(record)
      ? (managed?.version.version ?? null)
      : (record && !isCloudDirectory(record) ? null : (readSkillVersion(skillName) ?? null));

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
      pinnedVersion: record?.versionChoice ?? null,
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
    const body = await request.json() as {
      version?: string | null;
      followLatest?: boolean;
      legacyTargetId?: string;
      automatic?: boolean;
      updateOnly?: boolean;
      expectedRevision?: number;
      repair?: boolean;
    };
    const followLatest = body.followLatest === true || body.version === null;
    const requestedVersion = followLatest ? undefined : body.version;
    if (!followLatest && (typeof requestedVersion !== "string" || !requestedVersion)) {
      return NextResponse.json({ error: "version is required" }, { status: 400 });
    }

    const versionUrl = `${VERSIONS_BASE_URL}/${skillName}/version.json`;
    const versionRes = await fetch(versionUrl);
    if (!versionRes.ok) {
      return NextResponse.json({ error: "Failed to fetch version list" }, { status: 502 });
    }
    const versions = (await versionRes.json()) as VersionEntry[];
    const target = followLatest
      ? versions[0]
      : versions.find(v => v.version === requestedVersion);
    if (!target) {
      return NextResponse.json(
        { error: followLatest ? `No versions found for ${skillName}` : `Version ${requestedVersion} not found` },
        { status: 404 },
      );
    }

    const isAutomatic = body.automatic === true || body.updateOnly === true;
    return await installCloudPackage({
      name: skillName,
      url: `${VERSIONS_BASE_URL}/${skillName}/${target.file_name}`,
      type: getCloudSkill(skillName)?.type ?? "expert",
      fileHash: target.file_hash,
      legacyTargetId: body.legacyTargetId,
      automatic: body.automatic === true,
      updateOnly: body.updateOnly === true,
      repair: body.repair === true,
      pinVersion: followLatest ? false : !isAutomatic,
      ...(typeof body.expectedRevision === "number" ? { expectedRevision: body.expectedRevision } : {}),
    }, target.version);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to install version" },
      { status: 500 }
    );
  }
}
