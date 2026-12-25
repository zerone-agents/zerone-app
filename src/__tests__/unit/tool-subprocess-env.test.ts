import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildToolSubprocessEnv } from '../../lib/tool-subprocess-env';

describe('SDK tool subprocess environment', () => {
  it('keeps user variables and replaces PATH with the expanded tool path', () => {
    const result = buildToolSubprocessEnv({
      HOME: '/Users/example',
      PATH: '/usr/bin',
      USER_API_KEY: 'user-owned',
    }, '/tool/bin:/usr/bin');

    assert.equal(result.HOME, '/Users/example');
    assert.equal(result.USER_API_KEY, 'user-owned');
    assert.equal(result.PATH, '/tool/bin:/usr/bin');
  });

  it('removes Next.js and Zerone host runtime variables', () => {
    const result = buildToolSubprocessEnv({
      __NEXT_PRIVATE_STANDALONE_CONFIG: 'private-config',
      __NEXT_PRIVATE_ORIGIN: 'http://127.0.0.1:3000',
      TURBOPACK: '1',
      PORT: '3000',
      HOSTNAME: '127.0.0.1',
      NEXT_RUNTIME: 'nodejs',
      NODE_ENV: 'production',
      ZERONE: '1',
      ZERONE_WS_PORT: '3001',
      ZERONE_DATA_DIR: '/internal/data',
      ZERONE_CRON_SHUTDOWN_TOKEN: 'secret',
      ZERONE_MAIN_CONTROL_PORT: '4567',
      ZERONE_MAIN_CONTROL_TOKEN: 'control-secret',
      SAFE_VALUE: 'visible',
    }, '/usr/bin');

    assert.deepEqual(result, {
      SAFE_VALUE: 'visible',
      PATH: '/usr/bin',
    });
  });
});
