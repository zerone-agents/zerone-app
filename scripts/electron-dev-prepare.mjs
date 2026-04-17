import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFilePromise = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const betterSqliteDir = path.join(projectRoot, 'node_modules', 'better-sqlite3');
const releaseBinding = path.join(betterSqliteDir, 'build', 'Release', 'better_sqlite3.node');
const electronDevDir = path.join(projectRoot, 'electron-dev');
const electronBinding = path.join(electronDevDir, 'better_sqlite3_electron.node');

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function findBindingInDirectory(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === 'better_sqlite3.node') {
      return entryPath;
    }
    if (entry.isDirectory()) {
      const match = await findBindingInDirectory(entryPath);
      if (match) {
        return match;
      }
    }
  }

  return null;
}

async function findBindingInPrebuilds() {
  const prebuildsDir = path.join(betterSqliteDir, 'prebuilds');
  return (await pathExists(prebuildsDir)) ? findBindingInDirectory(prebuildsDir) : null;
}

async function getSharedBindingPath() {
  if (await pathExists(releaseBinding)) {
    return releaseBinding;
  }

  const prebuildBinding = await findBindingInPrebuilds();
  if (prebuildBinding) {
    return prebuildBinding;
  }

  return releaseBinding;
}

async function runElectronRebuild() {
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const { stdout, stderr } = await execFilePromise(
    npx,
    ['electron-rebuild', '-f', '-w', 'better-sqlite3'],
    {
      cwd: projectRoot,
      maxBuffer: 1024 * 1024 * 20,
    },
  );

  if (stdout.trim()) {
    console.log(stdout.trim());
  }
  if (stderr.trim()) {
    console.warn(stderr.trim());
  }
}

async function main() {
  await fs.mkdir(electronDevDir, { recursive: true });

  const sharedBinding = await getSharedBindingPath();
  const backupPath = `${sharedBinding}.bak`;

  if (await pathExists(backupPath)) {
    console.warn(`[electron-dev-prepare] Found existing backup at ${backupPath}; restoring it and skipping rebuild.`);
    await fs.copyFile(backupPath, sharedBinding);
    await fs.unlink(backupPath);
    return;
  }

  if (!(await pathExists(sharedBinding))) {
    console.warn(`[electron-dev-prepare] better-sqlite3 native binding not found at ${sharedBinding}; skipping rebuild.`);
    return;
  }

  try {
    await fs.copyFile(sharedBinding, backupPath);
    console.log(`[electron-dev-prepare] Backed up ${path.relative(projectRoot, sharedBinding)}.`);

    try {
      await runElectronRebuild();
    } catch (error) {
      console.warn('[electron-dev-prepare] electron-rebuild failed; continuing with existing bindings.');
      console.warn(error instanceof Error ? error.message : error);
      return;
    }

    if (await pathExists(sharedBinding)) {
      await fs.copyFile(sharedBinding, electronBinding);
      console.log(`[electron-dev-prepare] Wrote ${path.relative(projectRoot, electronBinding)}.`);
    } else {
      console.warn(`[electron-dev-prepare] Rebuilt binding not found at ${sharedBinding}; continuing.`);
    }
  } finally {
    if (await pathExists(backupPath)) {
      await fs.copyFile(backupPath, sharedBinding);
      await fs.unlink(backupPath);
      console.log(`[electron-dev-prepare] Restored ${path.relative(projectRoot, sharedBinding)}.`);
    }
  }
}

main().catch((error) => {
  console.warn('[electron-dev-prepare] Preparation failed; continuing with existing bindings.');
  console.warn(error instanceof Error ? error.message : error);
});
