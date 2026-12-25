export function skillUninstallUrl(name: string, targetId?: string): string {
  const path = `/api/skills/${encodeURIComponent(name)}/uninstall`;
  return targetId ? `${path}?targetId=${encodeURIComponent(targetId)}` : path;
}

export type SkillUninstallKind = 'managed' | 'legacy' | 'local';

export interface SkillUninstallPreview {
  targetId: string;
  directory: string;
  kind?: SkillUninstallKind;
  managed?: boolean;
  declarations?: string[];
  agents: string[];
}

export function isSkillUninstallPreview(value: unknown): value is SkillUninstallPreview {
  if (!value || typeof value !== 'object') return false;
  const preview = value as Partial<SkillUninstallPreview>;
  return typeof preview.targetId === 'string' && !!preview.targetId.trim()
    && typeof preview.directory === 'string' && !!preview.directory.trim()
    && (preview.kind === undefined || preview.kind === 'managed' || preview.kind === 'legacy' || preview.kind === 'local')
    && (preview.managed === undefined || typeof preview.managed === 'boolean')
    && (preview.declarations === undefined || (Array.isArray(preview.declarations)
      && preview.declarations.every(declaration => typeof declaration === 'string')))
    && Array.isArray(preview.agents) && preview.agents.every(agent => typeof agent === 'string');
}
