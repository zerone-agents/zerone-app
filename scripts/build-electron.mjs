import { build } from 'esbuild';
import fs from 'fs';
import path from 'path';

// Replace symlinks in standalone with real copies so electron-builder can package them
function resolveStandaloneSymlinks() {
  const standaloneModules = '.next/standalone/.next/node_modules';
  if (!fs.existsSync(standaloneModules)) return;

  const entries = fs.readdirSync(standaloneModules);
  for (const entry of entries) {
    const fullPath = path.join(standaloneModules, entry);
    const stat = fs.lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(fullPath);
      const resolved = path.resolve(standaloneModules, target);
      if (fs.existsSync(resolved)) {
        fs.rmSync(fullPath, { recursive: true, force: true });
        fs.cpSync(resolved, fullPath, { recursive: true });
        console.log(`Resolved symlink: ${entry} -> ${target}`);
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
    external: ['electron'],
    sourcemap: true,
    minify: false,
  };

  await build({
    ...shared,
    entryPoints: ['electron/main.ts'],
    outfile: 'dist-electron/main.js',
  });

  await build({
    ...shared,
    entryPoints: ['electron/preload.ts'],
    outfile: 'dist-electron/preload.js',
  });

  console.log('Electron build complete');

  // Copy better-sqlite3 native binary so it can be found by the bundled bindings module.
  // esbuild bundles the JS but the .node file must exist at runtime relative to dist-electron/.
  const nodeSource = path.join('node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
  const nodeDest = path.join('dist-electron', 'build', 'Release', 'better_sqlite3.node');
  if (fs.existsSync(nodeSource)) {
    fs.mkdirSync(path.dirname(nodeDest), { recursive: true });
    fs.copyFileSync(nodeSource, nodeDest);
    console.log(`Copied ${nodeSource} -> ${nodeDest}`);
  } else {
    console.warn('WARNING: better_sqlite3.node not found, skipping copy');
  }

  // Fix standalone symlinks after next build
  resolveStandaloneSymlinks();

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
}

buildElectron().catch((err) => {
  console.error(err);
  process.exit(1);
});
