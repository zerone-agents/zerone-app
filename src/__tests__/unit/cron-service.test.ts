import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

/* eslint-disable @typescript-eslint/no-require-imports */
const { CronService } = require('../../lib/cron/cron-service') as typeof import('../../lib/cron/cron-service');
const { CronRuntime } = require('../../lib/cron/cron-runtime') as typeof import('../../lib/cron/cron-runtime');

describe('CronService', () => {
  it('uses an injected runtime as its API facade', () => {
    const runtime = new CronRuntime();
    const service = new CronService(runtime);

    assert.equal(
      (service as unknown as { runtime?: unknown }).runtime,
      runtime,
    );
  });
});
