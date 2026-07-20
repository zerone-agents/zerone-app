/**
 * Tests for update download retry decision logic.
 *
 * Run with: npx tsx --test src/__tests__/unit/update-retry.test.ts
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  shouldRetry,
  MAX_DOWNLOAD_RETRIES,
} from '../../lib/update-retry';

describe('shouldRetry', () => {
  it('returns true when update available and under retry limit', () => {
    assert.equal(shouldRetry(true, 0, MAX_DOWNLOAD_RETRIES), true);
    assert.equal(shouldRetry(true, 1, MAX_DOWNLOAD_RETRIES), true);
    assert.equal(shouldRetry(true, 2, MAX_DOWNLOAD_RETRIES), true);
  });

  it('returns false when retry count reaches the limit', () => {
    assert.equal(shouldRetry(true, 3, MAX_DOWNLOAD_RETRIES), false);
    assert.equal(shouldRetry(true, 4, MAX_DOWNLOAD_RETRIES), false);
  });

  it('returns false when no update is available (e.g. check-phase error)', () => {
    assert.equal(shouldRetry(false, 0, MAX_DOWNLOAD_RETRIES), false);
    assert.equal(shouldRetry(false, 5, MAX_DOWNLOAD_RETRIES), false);
  });

  it('respects a custom maxRetries boundary', () => {
    assert.equal(shouldRetry(true, 0, 1), true);
    assert.equal(shouldRetry(true, 1, 1), false);
  });
});
