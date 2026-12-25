import path from 'node:path';
import { loadSkillsFromFilesystem, SkillRegistry } from '@zerone-agent/agent-sdk';
import { getZeroneSkillsDir } from './skill-scanner';

// Keep every successfully parsed declaration, including those shadowed by
// another package with the same SDK name. Do not mutate the runtime registry.
export async function discoverZeronePackages() {
  const root = getZeroneSkillsDir();
  const packages = new Map<string, { names: Set<string>; locations: Set<string> }>();
  class Inventory extends SkillRegistry {
    override register(...[skill]: Parameters<SkillRegistry['register']>) {
      if (!skill.location) return;
      const relative = path.relative(root, skill.location);
      const [folder, child] = relative.split(path.sep);
      if (!child || folder === '..' || path.isAbsolute(relative)) return;
      const entry = packages.get(folder) ?? { names: new Set<string>(), locations: new Set<string>() };
      entry.names.add(skill.name);
      entry.locations.add(path.resolve(skill.location));
      packages.set(folder, entry);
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
