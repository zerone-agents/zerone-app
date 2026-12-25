import {
  getCloudSkill,
  getManagedSkillVersion,
  getManagedSkillVersions,
  isManagedCloudSkill,
  type CloudSkillRecord,
  type ManagedSkillVersionRecord,
} from '@/lib/db';
import { hashSkillTree, isManagedRootUsable, validateManagedSkillRoot } from './managed-skill-storage';

export interface VerifiedManagedFallback {
  versionId: string;
  version: string | null;
  packageId: string;
  fileHash: string | null;
  declarations: string[];
  commands: string[];
  createdAt: string;
  treeHash: string | null;
}

export interface ManagedFallbackPreview {
  skillName: string;
  packageId: string;
  revision: number;
  activeVersionId: string | null;
  activeVersion: string | null;
  activeUsable: boolean;
  activeIssue: 'missing-version-record' | 'missing-directory' | 'modified' | 'invalid' | 'uninstalled' | null;
  fallbacks: VerifiedManagedFallback[];
  rejected: Array<{ versionId: string; version: string | null; reason: 'missing' | 'modified' | 'invalid' }>;
}

export async function previewManagedSkillFallbacks(skillName: string): Promise<ManagedFallbackPreview | null> {
  const record = getCloudSkill(skillName);
  if (!record || !isManagedCloudSkill(record)) return null;
  const activeVersion = record.activeVersionId ? getManagedSkillVersion(record.activeVersionId) : null;
  const activeRoot = activeVersion ? isManagedRootUsable(activeVersion.rootPath) : { usable: false };
  let activeUsable = !!activeVersion && activeRoot.usable;
  let activeProblem: 'modified' | 'invalid' | null = null;
  if (activeUsable && activeVersion) {
    if (activeVersion.treeHash && activeRoot.root) {
      try {
        if (hashSkillTree(activeRoot.root) !== activeVersion.treeHash) {
          activeUsable = false;
          activeProblem = 'modified';
        }
      } catch {
        activeUsable = false;
        activeProblem = 'modified';
      }
    }
    if (activeUsable && activeRoot.root) {
      if (!(await validateManagedSkillRoot(activeRoot.root))) {
        activeUsable = false;
        activeProblem = 'invalid';
      }
    }
  }
  const activeIssue: ManagedFallbackPreview['activeIssue'] = !record.activeVersionId
    ? 'uninstalled'
    : !activeVersion
      ? 'missing-version-record'
      : !activeRoot.usable ? 'missing-directory' : activeProblem;

  const fallbacks: VerifiedManagedFallback[] = [];
  const rejected: ManagedFallbackPreview['rejected'] = [];
  for (const version of getManagedSkillVersions(skillName)) {
    if (version.versionId === record.activeVersionId) continue;
    if (version.packageId !== record.packageId) continue;
    const rootInfo = isManagedRootUsable(version.rootPath);
    if (!rootInfo.usable || !rootInfo.root) {
      rejected.push({ versionId: version.versionId, version: version.version, reason: 'missing' });
      continue;
    }
    if (version.treeHash) {
      try {
        if (hashSkillTree(rootInfo.root) !== version.treeHash) {
          rejected.push({ versionId: version.versionId, version: version.version, reason: 'modified' });
          continue;
        }
      } catch {
        rejected.push({ versionId: version.versionId, version: version.version, reason: 'modified' });
        continue;
      }
    }
    const manifest = await validateManagedSkillRoot(rootInfo.root);
    if (!manifest) {
      rejected.push({ versionId: version.versionId, version: version.version, reason: 'invalid' });
      continue;
    }
    const declarations = version.declarations.length ? version.declarations : [...new Set(manifest.declarations)].sort();
    const commands = version.commands.length ? version.commands : [...new Set(manifest.commands)].sort();
    fallbacks.push({
      versionId: version.versionId,
      version: version.version,
      packageId: version.packageId,
      fileHash: version.fileHash,
      declarations,
      commands,
      createdAt: version.createdAt,
      treeHash: version.treeHash,
    });
  }
  return {
    skillName,
    packageId: record.packageId,
    revision: record.revision,
    activeVersionId: record.activeVersionId,
    activeVersion: activeVersion?.version ?? null,
    activeUsable,
    activeIssue,
    fallbacks,
    rejected,
  };
}

export async function verifyManagedFallbackVersion(
  skillName: string,
  versionId: string,
): Promise<{ record: CloudSkillRecord & { packageId: string }; version: ManagedSkillVersionRecord } | null> {
  const record = getCloudSkill(skillName);
  if (!record || !isManagedCloudSkill(record)) return null;
  const version = getManagedSkillVersion(versionId);
  if (!version || version.skillName !== skillName || version.packageId !== record.packageId) return null;
  const rootInfo = isManagedRootUsable(version.rootPath);
  if (!rootInfo.usable || !rootInfo.root) return null;
  if (version.treeHash) {
    try {
      if (hashSkillTree(rootInfo.root) !== version.treeHash) return null;
    } catch {
      return null;
    }
  }
  const manifest = await validateManagedSkillRoot(rootInfo.root);
  if (!manifest) return null;
  return { record, version };
}
