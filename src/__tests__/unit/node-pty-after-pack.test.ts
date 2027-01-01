import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import afterPack from '../../../scripts/after-pack.mjs';

interface AfterPackContext {
  appOutDir: string;
  electronPlatformName: string;
  packager: {
    info: { projectDir: string };
    appInfo: { productFilename: string };
  };
}

function withPackagedFixture(run: (context: AfterPackContext) => Promise<void>): Promise<void> {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-node-pty-after-pack-'));
  const context: AfterPackContext = {
    appOutDir: path.join(tempRoot, 'mac-arm64'),
    electronPlatformName: 'darwin',
    packager: {
      info: { projectDir: tempRoot },
      appInfo: { productFilename: 'Zerone' },
    },
  };

  return run(context).finally(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });
}

function writePackagedHelper(appOutDir: string, relativePath: string): string {
  const helperPath = path.join(appOutDir, relativePath);
  fs.mkdirSync(path.dirname(helperPath), { recursive: true });
  fs.writeFileSync(helperPath, 'spawn-helper');
  fs.chmodSync(helperPath, 0o644);
  return helperPath;
}

test('afterPack repairs every packaged node-pty spawn-helper on macOS', async () => {
  await withPackagedFixture(async (context) => {
    const helpers = [
      writePackagedHelper(
        context.appOutDir,
        path.join('Zerone.app', 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', 'node-pty', 'prebuilds', 'darwin-arm64', 'spawn-helper'),
      ),
      writePackagedHelper(
        context.appOutDir,
        path.join('Zerone.app', 'Contents', 'Resources', 'node_modules', 'node-pty', 'prebuilds', 'darwin-x64', 'spawn-helper'),
      ),
      writePackagedHelper(
        context.appOutDir,
        path.join('Zerone.app', 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', 'nested', 'node_modules', 'node-pty', 'build', 'Release', 'spawn-helper'),
      ),
    ];

    await afterPack(context);

    for (const helperPath of helpers) {
      if (process.platform === 'win32') {
        assert.equal(fs.readFileSync(helperPath, 'utf8'), 'spawn-helper');
      } else {
        assert.equal(fs.statSync(helperPath).mode & 0o777, 0o755);
      }
    }

    await afterPack(context);

    for (const helperPath of helpers) {
      if (process.platform === 'win32') {
        assert.equal(fs.readFileSync(helperPath, 'utf8'), 'spawn-helper');
      } else {
        assert.equal(fs.statSync(helperPath).mode & 0o777, 0o755);
      }
    }
  });
});

test('afterPack leaves packaged node-pty helpers unchanged outside macOS', async () => {
  await withPackagedFixture(async (context) => {
    const helperPath = writePackagedHelper(
      context.appOutDir,
      path.join('Zerone.app', 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', 'node-pty', 'prebuilds', 'linux-x64', 'spawn-helper'),
    );
    const modeBefore = fs.statSync(helperPath).mode & 0o777;

    await afterPack({ ...context, electronPlatformName: 'linux' });

    assert.equal(fs.statSync(helperPath).mode & 0o777, modeBefore);
  });
});
