import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createNodePtyFactory, readTerminalCapabilities, type NodePtyModule, type PtyProcess } from '../../../electron/pty-loader';

test('loader returns a factory when node-pty can be required', () => {
  const spawn = () => ({ pid: 1, onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }), write() {}, resize() {}, kill() {} });
  const factory = createNodePtyFactory(() => ({ spawn }));
  assert.equal(typeof factory, 'function');
});

test('loader forwards file, args, and options to node-pty spawn', () => {
  const calls: Array<{ file: string; args: string[]; options: unknown }> = [];
  const process: PtyProcess = {
    pid: 1,
    onData: () => ({ dispose() {} }),
    onExit: () => ({ dispose() {} }),
    write() {},
    resize() {},
    kill() {},
  };
  const spawn: NodePtyModule['spawn'] = (file, args, options) => {
    calls.push({ file, args, options });
    return process;
  };
  const factory = createNodePtyFactory(() => ({ spawn }));
  const options = { name: 'xterm-256color', cols: 80, rows: 24, cwd: '/repo', env: { TERM: 'xterm-256color' } };
  assert.equal(factory('/bin/zsh', ['-il'], options), process);
  assert.deepEqual(calls, [{ file: '/bin/zsh', args: ['-il'], options }]);
});

test('loader fails closed when the native binding cannot load', () => {
  const capabilities = readTerminalCapabilities(() => { throw new Error('binding missing'); });
  assert.deepEqual(capabilities, { available: false, error: 'binding missing' });
});

test('node-pty is packaged as an unpacked native resource', () => {
  const builder = readFileSync('electron-builder.yml', 'utf8');
  assert.match(builder, /from: node_modules\/node-pty\//);
  assert.match(builder, /to: node_modules\/node-pty\//);
  assert.match(builder, /\*\*\/node-pty\/\*\*/);
});
