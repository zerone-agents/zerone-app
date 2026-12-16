import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const afterSignPath = path.resolve('scripts/after-sign.js');

interface AfterSignContext {
  appOutDir: string;
  packager: {
    platform: { name: string };
    appInfo: { productFilename: string };
    config: { mac?: Record<string, unknown> };
  };
}

test('afterSign signs every packaged node-pty spawn-helper before the outer app', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-after-sign-'));
  const appOutDir = path.join(tempRoot, 'mac-arm64');
  const appPath = path.join(appOutDir, 'Zerone.app');
  const helpers = [
    path.join(appPath, 'Contents', 'Resources', 'node_modules', 'node-pty', 'build', 'Release', 'spawn-helper'),
    path.join(appPath, 'Contents', 'Resources', 'node_modules', 'node-pty', 'prebuilds', 'darwin-arm64', 'spawn-helper'),
    path.join(appPath, 'Contents', 'Resources', 'node_modules', 'node-pty', 'prebuilds', 'darwin-x64', 'spawn-helper'),
  ];
  for (const helper of helpers) {
    fs.mkdirSync(path.dirname(helper), { recursive: true });
    fs.writeFileSync(helper, 'spawn-helper');
  }

  const commands: string[] = [];
  t.mock.method(childProcess, 'execSync', ((command: string) => {
    commands.push(command);
    return Buffer.from('');
  }) as typeof childProcess.execSync);

  const previousIdentity = process.env.APPLE_SIGNING_IDENTITY;
  process.env.APPLE_SIGNING_IDENTITY = 'Developer ID Application: Test';
  try {
    delete require.cache[require.resolve(afterSignPath)];
    const afterSign = require(afterSignPath) as (context: AfterSignContext) => Promise<void>;
    await afterSign({
      appOutDir,
      packager: {
        platform: { name: 'mac' },
        appInfo: { productFilename: 'Zerone' },
        config: { mac: {} },
      },
    });
  } finally {
    if (previousIdentity === undefined) delete process.env.APPLE_SIGNING_IDENTITY;
    else process.env.APPLE_SIGNING_IDENTITY = previousIdentity;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  const signCommands = commands.filter((command) => command.startsWith('codesign ') && command.includes('--sign'));
  const appSignIndex = signCommands.findIndex((command) => command.endsWith(`"${appPath}"`));
  assert.notEqual(appSignIndex, -1);
  for (const helper of helpers) {
    const helperSignIndex = signCommands.findIndex((command) => command.endsWith(`"${helper}"`));
    assert.notEqual(helperSignIndex, -1, `missing release signing command for ${helper}`);
    assert.ok(helperSignIndex < appSignIndex, 'spawn-helper must be signed before the outer app');
    assert.match(signCommands[helperSignIndex], /--options runtime/, 'spawn-helper must enable hardened runtime');
  }
});
