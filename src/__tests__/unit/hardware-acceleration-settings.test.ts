import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();
const mainSource = readFileSync(join(root, 'electron/main.ts'), 'utf8');
const preloadSource = readFileSync(join(root, 'electron/preload.ts'), 'utf8');
const settingsSource = readFileSync(join(root, 'src/components/settings/GeneralSection.tsx'), 'utf8');
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };

test('hardware acceleration remains disabled by default and is configured before app readiness', () => {
  assert.match(mainSource, /const hardwareAccelerationEnabled = isHardwareAccelerationEnabled\(\);[\s\S]*?if \(!hardwareAccelerationEnabled\) \{[\s\S]*?app\.disableHardwareAcceleration\(\);/);
  assert.match(mainSource, /app\.whenReady\(\)/);
});

test('hardware acceleration settings return the saved preference until the next restart', () => {
  assert.match(mainSource, /ipcMain\.handle\('hardware-acceleration:get',[\s\S]*?enabled: isHardwareAccelerationEnabled\(\),[\s\S]*?activeEnabled: hardwareAccelerationEnabled,[\s\S]*?restartSupported: app\.isPackaged/);
  assert.match(settingsSource, /setHardwareAccelerationRestartRequired\(enabled !== activeEnabled\)/);
});

test('hardware acceleration setting is available to the settings renderer and requires restart', () => {
  assert.match(preloadSource, /hardwareAcceleration:\s*\{[\s\S]*?hardware-acceleration:set/);
  assert.match(preloadSource, /app:\s*\{[\s\S]*?app:restart/);
  assert.match(settingsSource, /settings\.hardwareAcceleration/);
  assert.match(settingsSource, /settings\.hardwareAccelerationRestartRequired/);
  assert.match(settingsSource, /settings\.restartNow/);
  assert.match(settingsSource, /disabled=\{!hardwareAccelerationAvailable\}/);
  assert.match(settingsSource, /settings\.hardwareAccelerationUnavailable/);
});

test('GPU diagnostics record startup and process failures', () => {
  assert.match(mainSource, /logGpuDiagnostic\('startup'/);
  assert.match(mainSource, /logGpuDiagnostic\('render-process-gone'/);
  assert.match(mainSource, /logGpuDiagnostic\('child-process-gone'/);
  assert.match(mainSource, /ipcMain\.handle\('app:restart'/);
  assert.match(mainSource, /if \(!app\.isPackaged\) \{[\s\S]*?errorCode: 'development'/);
  assert.match(mainSource, /setTimeout\(\(\) => \{[\s\S]*?shutdownCoordinator\.requestShutdown\(\{ source: 'app:restart', intent: 'restart' \}\);[\s\S]*?\}, 50\)/);
});

test('Electron development startup compiles the current main process and preload first', () => {
  assert.equal(packageJson.scripts['electron:compile'], 'node scripts/build-electron.mjs');
  assert.match(packageJson.scripts['electron:dev'], /^npm run electron:compile &&/);
});
