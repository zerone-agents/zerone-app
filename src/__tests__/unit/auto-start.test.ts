import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { buildSync } from 'esbuild';

const require = createRequire(import.meta.url);
const autoStartPath = path.resolve('electron/auto-start.ts');
const { outputFiles } = buildSync({
  entryPoints: [autoStartPath],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
});
const autoStartBundle = outputFiles[0].text;
const mainSource = readFileSync(path.resolve('electron/main.ts'), 'utf8');
const packageJson = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as { scripts: Record<string, string> };
const ciSource = readFileSync(path.resolve('.github/workflows/ci.yml'), 'utf8');

type LoginItemSettings = {
  openAtLogin?: boolean;
  wasOpenedAtLogin?: boolean;
  openAsHidden?: boolean;
  args?: string[];
};

type AutoStartModule = {
  AutoStartManager: new () => {
    enable(): Promise<void>;
    isAutoStartLaunch(): boolean | Promise<boolean>;
  };
};

function loadAutoStart(options: {
  platform: NodeJS.Platform;
  argv?: string[];
  autoStartEnv?: string;
  wasOpenedAtLogin?: boolean;
}) {
  const settings: LoginItemSettings = {
    openAtLogin: true,
    wasOpenedAtLogin: options.wasOpenedAtLogin ?? false,
  };
  const calls: LoginItemSettings[] = [];
  const electron = {
    app: {
      isPackaged: true,
      getLoginItemSettings: () => settings,
      setLoginItemSettings: (next: LoginItemSettings) => {
        calls.push(next);
        settings.openAtLogin = next.openAtLogin;
      },
    },
  };
  const fakeProcess = {
    platform: options.platform,
    argv: options.argv ?? [],
    env: options.autoStartEnv ? { ZERONE_AUTO_START: options.autoStartEnv } : {},
    execPath: '/Applications/Zerone.app/Contents/MacOS/Zerone',
  };
  const loaded = { exports: {} as AutoStartModule };
  const fakeRequire = (request: string) => request === 'electron' ? electron : require(request);
  new Function('module', 'exports', 'require', 'process', autoStartBundle)(
    loaded,
    loaded.exports,
    fakeRequire,
    fakeProcess,
  );
  return { manager: new loaded.exports.AutoStartManager(), calls };
}

test('macOS login launch is detected from wasOpenedAtLogin without --hidden', async () => {
  const { manager } = loadAutoStart({ platform: 'darwin', wasOpenedAtLogin: true });
  assert.equal(await manager.isAutoStartLaunch(), true);
});

test('macOS auto-start settings omit removed openAsHidden and unsupported args', async () => {
  const { manager, calls } = loadAutoStart({ platform: 'darwin' });
  await manager.enable();
  assert.deepEqual(calls, [{ openAtLogin: true }]);
});

test('Windows auto-start keeps --hidden launch arguments', async () => {
  const { manager, calls } = loadAutoStart({ platform: 'win32', argv: ['zerone.exe', '--hidden'] });
  assert.equal(await manager.isAutoStartLaunch(), true);
  await manager.enable();
  assert.deepEqual(calls, [{ openAtLogin: true, args: ['--hidden'] }]);
});

test('main process resolves login auto-start after ready and skips visible window creation', () => {
  assert.match(mainSource, /app\.whenReady\(\)\.then\(async \(\) => \{\s*if \(!gotTheLock\) return;\s*isAutoStartMode = autoStartManager\.isAutoStartLaunch\(\);/);
  assert.match(mainSource, /if \(!isAutoStartMode\) \{\s*createWindow\(`http:\/\/127\.0\.0\.1:\$\{port\}`\);\s*\}/);
  assert.match(mainSource, /if \(!isAutoStartMode\) \{\s*createWindow\(\);\s*\}/);
});

test('standard typecheck includes the Electron tsconfig in CI', () => {
  assert.match(packageJson.scripts.typecheck, /npm run typecheck:electron/);
  assert.match(packageJson.scripts['typecheck:electron'], /electron\/tsconfig\.json/);
  assert.match(ciSource, /npm run typecheck/);
});
