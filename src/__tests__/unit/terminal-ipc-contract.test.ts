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

test('terminal create delegates identity and dimensions to the validator', () => {
  assert.match(main, /ipcMain\.handle\('terminal:create'/);
  assert.match(main, /parseTerminalCreatePayload\(value\)/);
});

test('terminal write and resize use validated payloads', () => {
  assert.match(main, /ipcMain\.on\('terminal:write'/);
  assert.match(main, /parseTerminalWritePayload\(value\)/);
  assert.match(main, /ipcMain\.handle\('terminal:resize'/);
  assert.match(main, /parseTerminalResizePayload\(value\)/);
});

test('terminal kill validates its identity', () => {
  assert.match(main, /ipcMain\.handle\('terminal:kill'/);
  assert.match(main, /parseTerminalId\(value\)/);
});
