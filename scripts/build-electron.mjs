import { build } from 'esbuild';
import fs from 'fs';
import path from 'path';
import { copyMissingSharpBindings } from './copy-missing-sharp-bindings.mjs';
import { copyBetterSqlite3Prebuilds } from './copy-better-sqlite3-prebuilds.mjs';
import { ensureStandaloneDeps, remapStandaloneHashedEntries } from './ensure-standalone-deps.mjs';

function isInsideDir(baseDir, candidatePath) {
  const rel = path.relative(baseDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Replace only symlinks in standalone that escape `.next/standalone` with real
// copies so electron-builder can package them without breaking nested
// node_modules resolution (e.g. @lobehub/ui/node_modules/shiki -> @shikijs/*).
function resolveStandaloneSymlinks() {
  const standaloneRoot = path.resolve('.next/standalone');
  const standaloneModules = path.join(standaloneRoot, '.next/node_modules');
  if (!fs.existsSync(standaloneModules)) return;

  const entries = fs.readdirSync(standaloneModules);
  for (const entry of entries) {
    const fullPath = path.join(standaloneModules, entry);
    const stat = fs.lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(fullPath);
      const resolved = path.resolve(standaloneModules, target);
      if (isInsideDir(standaloneRoot, resolved)) {
        continue;
      }
      if (fs.existsSync(resolved)) {
        fs.rmSync(fullPath, { recursive: true, force: true });
        fs.cpSync(resolved, fullPath, { recursive: true });
        console.log(`Resolved external symlink: ${entry} -> ${target}`);
      }
    }
  }
}

async function buildElectron() {
  // Clean dist-electron/ before every build to prevent stale artifacts
  // from leaking into app.asar (caused v0.34 crash on upgrade).
  if (fs.existsSync('dist-electron')) {
    fs.rmSync('dist-electron', { recursive: true });
    console.log('Cleaned dist-electron/');
  }
  fs.mkdirSync('dist-electron', { recursive: true });

  const shared = {
    bundle: true,
    platform: 'node',
    target: 'node18',
    // SDK 4 exports optional conformance helpers from its root. esbuild resolves
    // their test-only peer before tree shaking, even when no helper is used.
    external: ['electron', 'better-sqlite3', 'vitest', 'node-pty'],
    sourcemap: true,
    minify: false,
  };

  // Bundled SDK tools resolve their prompt files beside the main module.
  const sdkTools = path.join('node_modules', '@zerone-agent', 'agent-sdk', 'dist', 'tools');
  for (const filename of fs.readdirSync(sdkTools).filter(name => name.endsWith('.txt'))) {
    fs.copyFileSync(path.join(sdkTools, filename), path.join('dist-electron', filename));
  }

  const mainBundle = await build({
    ...shared,
    // The main process is bundled as CommonJS. SDK modules resolve assets from their module URL.
    define: { 'import.meta.url': 'electronMainModuleUrl' },
    banner: { js: "const electronMainModuleUrl = require('node:url').pathToFileURL(__filename).href;" },
    entryPoints: ['electron/main.ts'],
    outfile: 'dist-electron/main.js',
    metafile: true,
  });
  if (Object.values(mainBundle.metafile.outputs).some(output => output.imports.some(item => item.path === 'vitest'))) {
    throw new Error('Electron production bundle retained an SDK test-only dependency');
  }

  await build({
    ...shared,
    entryPoints: ['electron/preload.ts'],
    outfile: 'dist-electron/preload.js',
  });

  console.log('Electron build complete');

  // Fix standalone symlinks after next build
  resolveStandaloneSymlinks();

  // Turbopack resolves better-sqlite3 from a hashed package directory whose
  // dynamically selected native prebuild is not reliably included by tracing.
  copyBetterSqlite3Prebuilds('node_modules', '.next/standalone');

  // Fill in runtime files and dependencies omitted by Next.js NFT tracing.
  const depResult = ensureStandaloneDeps(process.cwd(), '.next/standalone');
  console.log(
    `[standalone-deps] Checked ${depResult.packages} package(s), copied ${depResult.copiedFiles} missing file(s)`,
  );

  const remappedCount = remapStandaloneHashedEntries(process.cwd(), '.next/standalone');
  if (remappedCount > 0) {
    console.log(`[standalone-deps] Remapped ${remappedCount} hashed entry link(s) inside standalone`);
  }

  // Copy .next/static into standalone so the server can serve JS/CSS chunks
  // Next.js standalone output does NOT include static files by default
  const staticSrc = '.next/static';
  const staticDest = '.next/standalone/.next/static';
  if (fs.existsSync(staticSrc)) {
    fs.cpSync(staticSrc, staticDest, { recursive: true });
    console.log('Copied .next/static -> .next/standalone/.next/static');
  } else {
    console.warn('WARNING: .next/static not found, skipping copy');
  }

  // Copy public/ into standalone as well
  const publicSrc = 'public';
  const publicDest = '.next/standalone/public';
  if (fs.existsSync(publicSrc)) {
    fs.cpSync(publicSrc, publicDest, { recursive: true });
    console.log('Copied public/ -> .next/standalone/public');
  }

  // Ensure @img/sharp-* native bindings (including Windows DLLs) are complete
  // Next.js standalone trace may omit .dll files, causing sharp to fail at runtime
  ensureSharpNativeBindings();
}

function ensureSharpNativeBindings() {
  const standaloneModules = '.next/standalone/node_modules';
  const rootModules = 'node_modules';
  copyMissingSharpBindings(rootModules, standaloneModules);
}

buildElectron().catch((err) => {
  console.error(err);
  process.exit(1);
});
