import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

if (!['darwin', 'linux'].includes(process.platform)) {
  console.error(`Scoped preview race tests are not implemented for ${process.platform}.`);
  process.exitCode = 1;
} else {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'zerone-preview-native-race-'));
  const run = (args, env = process.env) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit', env });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Test process exited with code ${code}`)));
  });
  try {
    await copyFile(path.resolve('native/preview-posix.c'), path.join(temporary, 'preview-posix.c'));
    await copyFile(path.resolve('native/binding-race.gyp'), path.join(temporary, 'binding.gyp'));
    const require = createRequire(import.meta.url);
    await run([require.resolve('node-gyp/bin/node-gyp.js'), 'rebuild', '--directory', temporary]);
    const modulePath = path.join(temporary, 'build', 'Release', 'preview_scoped_race.node');
    await run(['--test-force-exit', '--import', 'tsx', '--test', '--import', './src/__tests__/unit/setup.ts', 'src/__tests__/unit/preview-posix-race.native.ts'], {
      ...process.env, PREVIEW_NATIVE_RACE_MODULE: modulePath,
    });
  } catch (error) {
    console.error('Native preview race tests failed:', error.message);
    process.exitCode = 1;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
