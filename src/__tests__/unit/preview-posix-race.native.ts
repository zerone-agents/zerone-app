import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const isPosix = process.platform === 'darwin' || process.platform === 'linux';
const modulePath = process.env.PREVIEW_NATIVE_RACE_MODULE;
/* The glob runner imports this file without the dedicated race build; skip it
 * there. `npm run test:preview-native-race` always provides the module. */
const available = isPosix && !!modulePath && path.isAbsolute(modulePath);
const raceModule = modulePath as string; // only dereferenced inside the available tests

describe('POSIX scoped open races', { skip: !available }, () => {
  for (const swapAt of ['ROOT', 'DIR'] as const) {
    it(`keeps its trusted directory handle when ${swapAt} is replaced`, { timeout: 5000 }, async () => {
      const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-native-race-'));
      const root = path.join(parent, 'root');
      const outside = path.join(parent, 'outside');
      fs.mkdirSync(path.join(root, 'dir'), { recursive: true });
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(root, 'dir', 'file'), 'trusted');
      fs.writeFileSync(path.join(outside, 'file'), 'outside');
      const stat = fs.statSync(root, { bigint: true });
      const script = 'const fs=require("fs"),m=require(process.argv[1]);const fd=m.openScoped(process.argv[2],"dir/file",BigInt(process.argv[3]),BigInt(process.argv[4]));try{process.stdout.write(fs.readFileSync(fd,"utf8"))}finally{fs.closeSync(fd)}';
      const child = spawn(process.execPath, ['-e', script, raceModule, root, String(stat.dev), String(stat.ino)], {
        env: { ...process.env, ZERONE_PREVIEW_TEST_PAUSE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let output = '';
      let pending = '';
      let swapped = false;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', chunk => {
        pending += chunk;
        let end: number;
        while ((end = pending.indexOf('\n')) >= 0) {
          const marker = pending.slice(0, end);
          pending = pending.slice(end + 1);
          if (marker === swapAt) {
            swapped = true;
            if (marker === 'ROOT') {
              fs.renameSync(root, path.join(parent, 'moved'));
              fs.mkdirSync(path.join(outside, 'dir'));
              fs.writeFileSync(path.join(outside, 'dir', 'file'), 'outside');
              fs.symlinkSync(outside, root);
            } else {
              fs.renameSync(path.join(root, 'dir'), path.join(root, 'moved'));
              fs.symlinkSync(outside, path.join(root, 'dir'));
            }
          }
          if (marker === 'ROOT' || marker === 'DIR') child.stdin.write('x');
        }
      });
      try {
        const code = await new Promise<number | null>((resolve, reject) => {
          child.once('error', reject);
          child.once('close', resolve);
        });
        assert.equal(code, 0);
        assert.equal(swapped, true);
        assert.equal(output, 'trusted');
      } finally {
        child.kill();
        fs.rmSync(parent, { recursive: true, force: true });
      }
    });
  }
});
