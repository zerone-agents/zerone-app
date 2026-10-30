import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repositoryOnlyDirectories, repositoryOnlyFiles } from './repository-trace-policy.mjs';

/** Next's instrumentation trace does not receive the route trace exclusions. */
export function pruneInstrumentationTrace(projectRoot) {
  const root = fs.realpathSync(projectRoot);
  const standalone = path.join(root, '.next', 'standalone');
  const manifestPath = path.join(root, '.next', 'server', 'instrumentation.js.nft.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.files) || manifest.files.some(file => typeof file !== 'string')) {
    throw new Error('Invalid instrumentation trace');
  }
  const repositoryOnly = file => {
    const relative = path.relative(root, path.resolve(path.dirname(manifestPath), file));
    return repositoryOnlyFiles.includes(relative)
      || repositoryOnlyDirectories.some(directory => relative.startsWith(`${directory}${path.sep}`));
  };
  const removed = manifest.files.filter(repositoryOnly);
  if (!removed.length) return 0;
  const copiedFiles = [];
  // Next has already copied traced assets. Remove only the explicitly excluded
  // files it copied, leaving runtime modules, sibling projects and user data alone.
  for (const file of removed) {
    const relative = path.relative(root, path.resolve(path.dirname(manifestPath), file));
    const copied = path.join(standalone, relative);
    if (!fs.existsSync(copied)) continue;
    const parent = fs.realpathSync(path.dirname(copied));
    const standaloneRoot = fs.realpathSync(standalone);
    if (parent !== standaloneRoot && !parent.startsWith(`${standaloneRoot}${path.sep}`)) {
      throw new Error('Refusing to remove an asset through an external directory symlink');
    }
    copiedFiles.push(copied);
  }
  for (const copied of copiedFiles) fs.rmSync(copied, { force: true });
  manifest.files = manifest.files.filter(file => !repositoryOnly(file));
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const copiedManifest = path.join(standalone, '.next', 'server', 'instrumentation.js.nft.json');
  if (fs.existsSync(copiedManifest)) fs.writeFileSync(copiedManifest, JSON.stringify(manifest));
  return removed.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`[instrumentation-trace] Removed ${pruneInstrumentationTrace(process.cwd())} repository-only assets`);
}
