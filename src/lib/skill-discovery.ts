import path from 'node:path';
import { loadSkillsFromFilesystem, SkillRegistry } from '@zerone-agent/agent-sdk';
import { getZeroneSkillsDir } from './skill-scanner';

// Keep every successfully parsed declaration, including those shadowed by
// another package with the same SDK name. Do not mutate the runtime registry.
export async function discoverZeronePackages(): Promise<Map<string, Set<string>>> {
  const root = getZeroneSkillsDir();
  const packages = new Map<string, Set<string>>();
  class Inventory extends SkillRegistry {
    override register(...[skill]: Parameters<SkillRegistry['register']>) {
      if (!skill.location) return;
      const relative = path.relative(root, skill.location);
      const [folder, child] = relative.split(path.sep);
      if (!child || folder === '..' || path.isAbsolute(relative)) return;
      const names = packages.get(folder) ?? new Set<string>();
      names.add(skill.name);
      packages.set(folder, names);
    }
  }
  await loadSkillsFromFilesystem(process.cwd(), ['user'], { extraUserSkillDirs: [root] }, new Inventory());
  return packages;
}

// Stage under a private project root so unrelated user skills cannot make an
// empty archive appear valid. The SDK applies its normal nested discovery rules.
export async function stagedManifest(root: string) {
  const registry = new SkillRegistry();
  const { errors } = await loadSkillsFromFilesystem(root, ['project'], undefined, registry);
  const skills = registry.getAll();
  if (errors.length || !skills.length) return;
  return {
    declarations: skills.map(skill => skill.name),
    commands: skills.flatMap(skill => [skill.name, ...skill.aliases ?? []]),
  };
}
