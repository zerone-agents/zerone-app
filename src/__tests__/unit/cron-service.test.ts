import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

/* eslint-disable @typescript-eslint/no-require-imports */
const { CronService } = require('../../lib/cron/cron-service') as typeof import('../../lib/cron/cron-service');

describe('CronService', () => {
  it('retains an injected headless executor', () => {
    const executor = async () => {};
    const service = new CronService(executor);

    assert.equal(
      (service as unknown as { headlessExecutor?: unknown }).headlessExecutor,
      executor,
    );

    service.stop();
  });
});
