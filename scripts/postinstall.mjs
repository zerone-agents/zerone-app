import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

// ── Constants ──

// Electron version - must match installed electron version
// When upgrading electron, update this version
const ELECTRON_VERSION = '40.9.1';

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

const SDK_GIT_URL = 'git@github.com:Zerone-Agent/open-agent-sdk.git';
const SDK_GIT_BRANCH = 'refactor/cron-dynamic-agent-selection';
const SDK_PATH = 'node_modules/@codeany/open-agent-sdk';

async function restoreSdkSource() {
  const tsconfigPath = path.join(SDK_PATH, 'tsconfig.json');
  const srcPath = path.join(SDK_PATH, 'src');

  // Source already present — nothing to do
  if (fs.existsSync(tsconfigPath) && fs.existsSync(srcPath)) {
    return;
  }

  log('SDK source missing (npm stripped files field), cloning from git...');
  const tmpDir = `${SDK_PATH}-tmp`;

  try {
    // Clean up any previous attempt
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true });
    }

    // Shallow clone the specific branch
    await runCommand('git', ['clone', '--depth', '1', '--branch', SDK_GIT_BRANCH, SDK_GIT_URL, tmpDir]);

    // Copy source files into the npm-installed package
    const entries = fs.readdirSync(tmpDir);
    for (const entry of entries) {
      if (entry === 'node_modules' || entry === '.git') continue;
      const src = path.join(tmpDir, entry);
      const dest = path.join(SDK_PATH, entry);
      fs.cpSync(src, dest, { recursive: true });
    }

    log('SDK source restored from git');

    // Install SDK devDependencies for type declarations
    const sdkPkgJson = path.join(SDK_PATH, 'package.json');
    if (fs.existsSync(sdkPkgJson)) {
      const pkg = JSON.parse(fs.readFileSync(sdkPkgJson, 'utf8'));
      const devDeps = pkg.devDependencies || {};
      const pkgs = Object.entries(devDeps).map(([name, ver]) => `${name}@${ver}`);
      if (pkgs.length > 0) {
        log('Installing SDK devDependencies for type declarations...');
        try {
          const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
          await runCommand(npmCmd, ['install', '--save-dev', ...pkgs], { cwd: SDK_PATH });
        } catch (installErr) {
          log(`Warning: SDK devDeps install failed: ${installErr.message}`);
        }
      }
    }
  } catch (err) {
    log(`Warning: Failed to clone SDK source: ${err.message}`);
    log('The SDK may not compile correctly without source files');
  } finally {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true });
    }
  }
}

async function patchSdkTsconfig() {
  const tsconfigPath = path.join(SDK_PATH, 'tsconfig.json');

  if (!fs.existsSync(tsconfigPath)) {
    log('SDK tsconfig not found, skipping patch');
    return;
  }

  try {
    const content = fs.readFileSync(tsconfigPath, 'utf8');
    const config = JSON.parse(content);

    config.exclude = [...(config.exclude || []), '**/__tests__/**'];

    fs.writeFileSync(tsconfigPath, JSON.stringify(config, null, 2));
    log('Patched SDK tsconfig.json');
  } catch (err) {
    log(`Warning: Failed to patch SDK tsconfig: ${err.message}`);
  }
}

async function compileSdk() {
  if (!fs.existsSync(SDK_PATH)) {
    log('SDK not found, skipping compile');
    return;
  }

  if (!fs.existsSync(path.join(SDK_PATH, 'tsconfig.json'))) {
    log('SDK has no tsconfig, skipping compile');
    return;
  }

  log('Compiling SDK...');
  try {
    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    await runCommand(npxCmd, ['tsc', '--noEmitOnError', 'false'], {
      cwd: SDK_PATH,
    });
    log('SDK compiled successfully');
  } catch (err) {
    log(`Warning: SDK compile had errors (expected): ${err.message}`);
  }
}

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

// ── Main ──

async function main() {
  log('Running postinstall tasks...');

  try {
    await restoreSdkSource();
    await patchSdkTsconfig();
    await compileSdk();
    await installBetterSqlite3Electron();
    log('All tasks completed');
  } catch (err) {
    console.error('[postinstall] Error:', err.message);
    process.exit(1);
  }
}

main();
