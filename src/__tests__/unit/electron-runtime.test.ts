import assert from 'node:assert/strict';
import test from 'node:test';
import { isElectronAppRuntime } from '../../lib/electron-runtime';

test('identifies a real Electron app runtime', () => {
  assert.equal(isElectronAppRuntime({ electron: '40.0.0' }, {}), true);
});

test('rejects Electron running in Node compatibility mode', () => {
  assert.equal(
    isElectronAppRuntime({ electron: '40.0.0' }, { ELECTRON_RUN_AS_NODE: '1' }),
    false
  );
});

test('rejects a plain Node.js runtime', () => {
  assert.equal(isElectronAppRuntime({ node: '22.0.0' }, {}), false);
});
