import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = readFileSync('electron/main.ts', 'utf8');
const preload = readFileSync('electron/preload.ts', 'utf8');
const types = readFileSync('src/types/electron.d.ts', 'utf8');

test('terminal capability IPC is wired through preload and types', () => {
  assert.match(main, /ipcMain\.handle\('terminal:capabilities'/);
  assert.match(preload, /getCapabilities: \(\) => ipcRenderer\.invoke\('terminal:capabilities'\)/);
  assert.match(types, /getCapabilities: \(\) => Promise<TerminalCapabilities>/);
});

test('terminal create validates identity and dimensions', () => {
  assert.match(main, /Number\.isInteger\(opts\.cols\)/);
  assert.match(main, /Number\.isInteger\(opts\.rows\)/);
  assert.match(main, /typeof opts\.id !== 'string'/);
});

test('terminal resize validates identity and dimensions', () => {
  assert.match(main, /typeof data\.id !== 'string'/);
  assert.match(main, /Number\.isInteger\(data\.cols\)/);
  assert.match(main, /Number\.isInteger\(data\.rows\)/);
  assert.match(main, /data\.cols <= 0/);
  assert.match(main, /data\.rows <= 0/);
});
