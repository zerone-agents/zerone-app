import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

// ── Constants ──

const electronPackageJson = JSON.parse(
  fs.readFileSync(new URL('../node_modules/electron/package.json', import.meta.url), 'utf-8'),
);
const ELECTRON_VERSION = electronPackageJson.version;

// ── Helper functions ──

function log(message) {
  console.log(`[postinstall] ${message}`);
}

function getCurrentPlatformArch() {
  const platform = process.platform;
  const arch = process.arch;

  if (platform === 'darwin') {
    return arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
  }
  if (platform === 'win32') {
    return arch === 'x64' ? 'win32-x64' : 'win32-ia32';
  }
  if (platform === 'linux') {
    return arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
  }

  return `${platform}-${arch}`;
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, {
      stdio: 'pipe',
      shell: process.platform === 'win32',
      ...options,
    });

    let stdout = '';
    let stderr = '';

    proc.stdout?.on('data', (data) => {
      stdout += data.toString();
      process.stdout.write(data);
    });

    proc.stderr?.on('data', (data) => {
      stderr += data.toString();
      process.stderr.write(data);
    });

    proc.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`Command failed with exit code ${code}: ${stderr}`));
      }
    });

    proc.on('error', reject);
  });
}

// ── Tasks ──

async function installBetterSqlite3Electron() {
  const betterSqlitePath = 'node_modules/better-sqlite3';

  if (!fs.existsSync(betterSqlitePath)) {
    log('better-sqlite3 not found, skipping');
    return;
  }

  const currentPlatform = getCurrentPlatformArch();
  log(`Current platform: ${currentPlatform}`);
  log(`Target: Electron v${ELECTRON_VERSION}`);

  // Check existing binary
  const binaryPath = path.join(betterSqlitePath, 'build/Release/better_sqlite3.node');
  const binaryExists = fs.existsSync(binaryPath);

  if (binaryExists) {
    // Try to verify it's compatible with Electron
    log('Existing binary found, will reinstall for Electron...');
  }

  log(`Downloading better-sqlite3 prebuilt binary for ${currentPlatform}...`);

  try {
    // Run prebuild-install for electron runtime with force to overwrite
    const args = [
      'prebuild-install',
      '--runtime=electron',
      `--target=${ELECTRON_VERSION}`,
      `--arch=${process.arch}`,
      '--force', // Force reinstall even if binary exists
      '--verbose',
    ];

    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    await runCommand(npxCmd, args, {
      cwd: betterSqlitePath,
    });

    // Verify the binary was installed
    if (!fs.existsSync(binaryPath)) {
      throw new Error('Binary not found after install');
    }

    const stats = fs.statSync(binaryPath);
    log(`✓ better-sqlite3 Electron binary installed (${(stats.size / 1024 / 1024).toFixed(2)} MB)`);
  } catch (err) {
    log(`✗ Failed to install Electron binary: ${err.message}`);
    log('  Falling back to node binary - this may cause issues in Electron runtime');
    log('  To fix: ensure you have internet connection and better-sqlite3 supports Electron v${ELECTRON_VERSION}');
  }
}

function patchLobehubMermaidSecurityLevel() {
  const filePath = 'node_modules/@lobehub/ui/es/hooks/useMermaid.mjs';

  if (!fs.existsSync(filePath)) {
    log('@lobehub/ui not found, skipping mermaid patch');
    return;
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  const original = 'securityLevel = "strict"';
  const patched = 'securityLevel = "loose"';

  if (content.includes(patched)) {
    log('✓ mermaid securityLevel already patched');
    return;
  }

  if (!content.includes(original)) {
    log('⚠ mermaid securityLevel pattern not found, skipping');
    return;
  }

  fs.writeFileSync(filePath, content.replace(original, patched), 'utf-8');
  log('✓ Patched @lobehub/ui mermaid securityLevel: strict → loose');
}

function patchLobehubStreamAnimation() {
  const packageRoot = 'node_modules/@lobehub/ui';
  const patchRoot = 'patches/lobehub-ui-5.23.1';
  const packageJsonPath = path.join(packageRoot, 'package.json');

  if (!fs.existsSync(packageJsonPath)) {
    log('@lobehub/ui not found, skipping stream animation patch');
    return;
  }

  const { version } = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
  if (version !== '5.23.1') {
    log(`@lobehub/ui ${version} is not supported by the stream animation patch, skipping`);
    return;
  }

  for (const relativePath of [
    'es/Image/components/usePreview.mjs',
    'es/Image/components/usePreviewGroup.mjs',
    'es/Markdown/Markdown.mjs',
    'es/Markdown/type.d.mts',
    'es/Markdown/SyntaxMarkdown/StreamdownRender.mjs',
    'es/Markdown/plugins/rehypeStreamAnimated.mjs',
    'es/Markdown/plugins/rehypeKatexDir.mjs',
  ]) {
    const sourcePath = path.join(patchRoot, relativePath);
    const targetPath = path.join(packageRoot, relativePath);
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`Missing LobeUI stream animation patch file: ${sourcePath}`);
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const content = fs.readFileSync(sourcePath, 'utf-8')
      .replaceAll(/\.\.\/\.\.\/node_modules\/\.pnpm\/unist-util-visit@[^/]+\/node_modules\/unist-util-visit\/lib\/index\.mjs/g, 'unist-util-visit')
      .replaceAll(/\.\.\/\.\.\/node_modules\/\.pnpm\/unist-util-visit-parents@[^/]+\/node_modules\/unist-util-visit-parents\/lib\/index\.mjs/g, 'unist-util-visit-parents');
    fs.writeFileSync(targetPath, content, 'utf-8');
  }

  log('✓ Applied @lobehub/ui stream animation patch');
}

// ── Main ──

async function main() {
  log('Running postinstall tasks...');

  try {
    await installBetterSqlite3Electron();
    patchLobehubMermaidSecurityLevel();
    patchLobehubStreamAnimation();
    log('All tasks completed');
  } catch (err) {
    console.error('[postinstall] Error:', err.message);
    process.exit(1);
  }
}

main();
