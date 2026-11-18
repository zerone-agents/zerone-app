import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const isWindows = process.platform === 'win32';
const modulePath = process.env.PREVIEW_NATIVE_RACE_MODULE;
/* The glob runner imports this file without the dedicated race build; skip it
 * there. `npm run test:preview-native-race` always provides the module. */
const available = isWindows && !!modulePath && path.isAbsolute(modulePath);

describe('Windows scoped open races', { skip: !available }, () => {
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
      /* The child reads through its own native verbs: the scoped fd is a
       * module-internal token on Windows (libuv keeps its own fd table). */
      const script = 'const m=require(process.argv[1]);const fd=m.openScoped(process.argv[2],"dir/file",BigInt(process.argv[3]),BigInt(process.argv[4]));const stat=m.statScoped(fd);const buffer=Buffer.alloc(Number(stat.size));let offset=0;while(offset<buffer.length){const read=m.readScoped(fd,buffer,offset,buffer.length-offset,offset);if(read===0)break;offset+=read;}m.closeScoped(fd);process.stdout.write(buffer.subarray(0,offset).toString());';
      const child = spawn(process.execPath, ['-e', script, modulePath!, root, String(stat.dev), String(stat.ino)], {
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
          /* The MSVC CRT writes stderr in text mode: "ROOT\n" arrives as "ROOT\r\n". */
          const marker = pending.slice(0, end).replace(/\r+$/, '');
          pending = pending.slice(end + 1);
          if (marker === swapAt && !swapped) {
            swapped = true;
            /* Junctions replace the path entry while the child's handle keeps
             * pointing at the trusted object — no symlink privilege needed. */
            if (marker === 'ROOT') {
              fs.renameSync(root, path.join(parent, 'moved'));
              fs.mkdirSync(path.join(outside, 'dir'));
              fs.writeFileSync(path.join(outside, 'dir', 'file'), 'outside');
              fs.symlinkSync(outside, root, 'junction');
            } else {
              fs.renameSync(path.join(root, 'dir'), path.join(root, 'moved'));
              fs.symlinkSync(outside, path.join(root, 'dir'), 'junction');
            }
          }
          child.stdin.write('x');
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
