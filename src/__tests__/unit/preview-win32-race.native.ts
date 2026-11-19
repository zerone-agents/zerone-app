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
const raceModule = modulePath as string; // only dereferenced inside the available tests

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

  it('binds named stream copies to the trusted file when the path is swapped', { timeout: 5000 }, async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-native-race-'));
    const root = path.join(parent, 'root');
    const source = path.join(root, 'source.txt');
    const staged = path.join(root, 'staged.txt');
    const evil = path.join(root, 'evil.txt');
    fs.mkdirSync(root);
    fs.writeFileSync(source, 'trusted');
    fs.writeFileSync(source + ':Zone.Identifier', 'trusted-marker');
    fs.writeFileSync(staged, 'staged');
    fs.writeFileSync(evil, 'evil');
    fs.writeFileSync(evil + ':Zone.Identifier', 'evil-marker');
    const identity = fs.statSync(root, { bigint: true });
    const script = 'const m=require(process.argv[1]);const fdS=m.openScoped(process.argv[2],"source.txt",BigInt(process.argv[3]),BigInt(process.argv[4]));const fdD=m.openScopedWrite(process.argv[2],"staged.txt",BigInt(process.argv[3]),BigInt(process.argv[4]));try{m.copyMetadata(fdS,fdD);process.stdout.write("OK")}catch(e){process.stdout.write("ERR:"+e.message);process.exitCode=1}finally{m.closeScoped(fdS);m.closeScoped(fdD)}';
    const child = spawn(process.execPath, ['-e', script, raceModule, root, String(identity.dev), String(identity.ino)], {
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
        /* The MSVC CRT writes stderr in text mode: markers arrive CRLF-terminated. */
        const marker = pending.slice(0, end).replace(/\r+$/, '');
        pending = pending.slice(end + 1);
        if (marker === 'STREAM' && !swapped) {
          swapped = true;
          /* After the child resolved the trusted paths but before it opens the
           * streams: move the real file away and hardlink the foreign file
           * onto the resolved source path. */
          fs.renameSync(source, path.join(root, 'original.txt'));
          fs.linkSync(evil, source);
        }
        child.stdin.write('x');
      }
    });
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      assert.equal(swapped, true);
      assert.equal(code, 1);
      assert.match(output, /ERR:.*does not belong to the trusted file/);
      /* The foreign stream data must never reach the staged file: the source
       * stream fails binding verification before any read, so the destination
       * stream is not even created. */
      let stagedStream = '';
      const stagedStreamPath = staged + ':Zone.Identifier';
      if (fs.existsSync(stagedStreamPath)) stagedStream = fs.readFileSync(stagedStreamPath, 'utf8');
      assert.equal(stagedStream, '');
      assert.equal(fs.readFileSync(staged, 'utf8'), 'staged');
      assert.equal(fs.readFileSync(evil + ':Zone.Identifier', 'utf8'), 'evil-marker');
    } finally {
      child.kill();
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('undoes destination stream creation when the destination path is swapped', { timeout: 5000 }, async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-native-race-'));
    const root = path.join(parent, 'root');
    const source = path.join(root, 'source.txt');
    const staged = path.join(root, 'staged.txt');
    const foreign = path.join(root, 'foreign.txt');
    fs.mkdirSync(root);
    fs.writeFileSync(source, 'trusted');
    fs.writeFileSync(source + ':Zone.Identifier', 'trusted-marker');
    fs.writeFileSync(staged, 'staged');
    fs.writeFileSync(foreign, 'foreign'); /* no named streams */
    const identity = fs.statSync(root, { bigint: true });
    const script = 'const m=require(process.argv[1]);const fdS=m.openScoped(process.argv[2],"source.txt",BigInt(process.argv[3]),BigInt(process.argv[4]));const fdD=m.openScopedWrite(process.argv[2],"staged.txt",BigInt(process.argv[3]),BigInt(process.argv[4]));try{m.copyMetadata(fdS,fdD);process.stdout.write("OK")}catch(e){process.stdout.write("ERR:"+e.message);process.exitCode=1}finally{m.closeScoped(fdS);m.closeScoped(fdD)}';
    const child = spawn(process.execPath, ['-e', script, raceModule, root, String(identity.dev), String(identity.ino)], {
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
        const marker = pending.slice(0, end).replace(/\r+$/, '');
        pending = pending.slice(end + 1);
        if (marker === 'STREAM' && !swapped) {
          swapped = true;
          /* Swap the destination path: the stream open creates an empty named
           * stream on the foreign file unless the binding check undoes it. */
          fs.renameSync(staged, path.join(root, 'staged-old.txt'));
          fs.linkSync(foreign, staged);
        }
        child.stdin.write('x');
      }
    });
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      assert.equal(swapped, true);
      assert.equal(code, 1);
      assert.match(output, /ERR:.*does not belong to the trusted file/);
      /* The empty stream created on the foreign file before the mismatch must
       * be deleted through the open handle: no residue remains. */
      assert.equal(fs.existsSync(foreign + ':Zone.Identifier'), false, 'empty stream on the foreign file must be deleted');
      assert.equal(fs.readFileSync(foreign, 'utf8'), 'foreign');
      assert.equal(fs.readFileSync(path.join(root, 'staged-old.txt'), 'utf8'), 'staged');
      assert.equal(fs.readFileSync(source + ':Zone.Identifier', 'utf8'), 'trusted-marker');
    } finally {
      child.kill();
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
});