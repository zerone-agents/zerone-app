import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveWebSocketPort } from '../../../electron/server-port';

test('uses the adjacent port for the Electron development server', () => {
  assert.equal(resolveWebSocketPort({ isDev: true, serverPort: 3000, wsServerPort: null }), 3001);
});

test('uses the allocated WebSocket port in packaged mode', () => {
  assert.equal(resolveWebSocketPort({ isDev: false, serverPort: 4123, wsServerPort: 4567 }), 4567);
});
