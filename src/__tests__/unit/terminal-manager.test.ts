import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TerminalManager } from '../../../electron/terminal-manager';
import type { PtyFactory, PtyProcess } from '../../../electron/pty-loader';

test('TerminalManager writes, resizes, and kills the PTY instance', () => {
  const calls: string[] = [];
  const pty: PtyProcess = {
    pid: 42,
    onData: () => ({ dispose() {} }),
    onExit: () => ({ dispose() {} }),
    write: data => calls.push(`write:${data}`),
    resize: (cols, rows) => calls.push(`resize:${cols}x${rows}`),
    kill: () => calls.push('kill'),
  };
  const factory: PtyFactory = () => pty;
  const manager = new TerminalManager(() => factory);
  manager.create('one', { cwd: process.cwd(), cols: 80, rows: 24 });
  manager.write('one', 'pwd\n');
  manager.resize('one', 120, 40);
  manager.kill('one');
  assert.deepEqual(calls, ['write:pwd\n', 'resize:120x40', 'kill']);
});

test('TerminalManager reports unavailable when the factory throws', () => {
  const manager = new TerminalManager(() => { throw new Error('binding missing'); });
  assert.deepEqual(manager.getCapabilities(), { available: false, error: 'binding missing' });
  assert.throws(() => manager.create('one', { cwd: process.cwd(), cols: 80, rows: 24 }), /binding missing/);
});
