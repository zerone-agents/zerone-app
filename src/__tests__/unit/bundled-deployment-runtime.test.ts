import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const builderSource = readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
const packSource = readFileSync(path.join(root, 'scripts/pack-electron.ts'), 'utf8');
const configSource = readFileSync(path.join(root, 'electron/config.ts'), 'utf8');
const mainSource = readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
const updaterSource = readFileSync(path.join(root, 'electron/updater.ts'), 'utf8');
const preloadSource = readFileSync(path.join(root, 'electron/preload.ts'), 'utf8');
const updaterHookSource = readFileSync(path.join(root, 'src/hooks/useUpdater.ts'), 'utf8');
const electronTypesSource = readFileSync(path.join(root, 'src/types/electron.d.ts'), 'utf8');

test('declares the macOS 13 minimum required by Electron 45', () => {
  assert.match(builderSource, /minimumSystemVersion:\s*["']?13(?:\.0)?["']?/);
});

test('packages only the selected deployment entry at the resources root', () => {
  assert.doesNotMatch(builderSource, /to: deployment\.yaml/);
  assert.match(packSource, /\{ from: deploymentPath, to: 'deployment\.yaml' \}/);
  assert.match(packSource, /selectDeploymentConfig/);
});

test('does not select Hub or auth endpoints from runtime environment variables', () => {
  for (const variable of ['AUTH_BACKEND_URL', 'AGENTS_API_URL', 'AUTH_TENANT']) {
    assert.doesNotMatch(configSource, new RegExp(`process\\.env\\.${variable}`));
    assert.doesNotMatch(mainSource, new RegExp(`${variable}:\\s*process\\.env`));
  }
});

test('binds the packaged Next child to deployment identity without passing endpoint URLs', () => {
  assert.match(mainSource, /ZERONE_DEPLOYMENT_ID:\s*deployment\.id/);
  assert.match(mainSource, /ZERONE_DEPLOYMENT_FINGERPRINT:\s*deployment\.fingerprint/);
  assert.doesNotMatch(mainSource, /ZERONE_(?:HUB|AUTH)_URL/);
  assert.match(mainSource, /delete env\.AUTH_BACKEND_URL/);
  assert.match(mainSource, /delete env\.AGENTS_API_URL/);
  assert.match(mainSource, /delete env\.AUTH_TENANT/);
});

test('handles OAuth callbacks only for bundled Casdoor deployments without logging their URL', () => {
  assert.match(mainSource, /getDeploymentConfig\(\)\.auth\.mode !== 'casdoor'/);
  assert.doesNotMatch(mainSource, /Received protocol URL/);
});

test('initializes deployment configuration before silent authentication', () => {
  assert.match(mainSource, /initializeDeploymentConfig\(\)/);
  assert.match(mainSource, /trySilentAuth\(\)/);
  const readySource = mainSource.slice(mainSource.indexOf("app.whenReady().then"));
  assert.ok(
    readySource.indexOf('initializeDeploymentConfig()')
      < readySource.lastIndexOf('initializeAuthenticationAfterServerReady()'),
  );
});

test('starts the updater only with the bundled deployment update policy', () => {
  assert.match(mainSource, /updateUrl: deployment\.updates\.enabled/);
  assert.match(mainSource, /deployment\.updates\.baseUrl/);
  assert.match(updaterSource, /if \(!updaterEnabled\) return null/);
});

test('exposes updater capability to the renderer', () => {
  assert.match(mainSource, /ipcMain\.handle\('updater:is-enabled'/);
  assert.match(preloadSource, /isEnabled: \(\) => ipcRenderer\.invoke\('updater:is-enabled'\)/);
  assert.match(updaterHookSource, /api\.isEnabled\(\)/);
  assert.match(electronTypesSource, /isEnabled: \(\) => Promise<boolean>/);
});
