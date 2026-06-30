/**
 * Tests for update hop (checkpoint version) feed-switch logic.
 *
 * Run with: npm run test:unit
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { decideNextFeed, UPDATE_HOP } from '../../lib/update-hop';

describe('decideNextFeed', () => {
  it('returns the next feed URL at the floor version when DB is ready', () => {
    assert.ok(UPDATE_HOP);
    assert.equal(decideNextFeed('0.8.0', true, UPDATE_HOP), UPDATE_HOP.nextFeedUrl);
  });

  it('returns null when DB is not ready (do not switch feed yet)', () => {
    assert.equal(decideNextFeed('0.8.0', false, UPDATE_HOP), null);
  });

  it('returns null for the post-floor version 1.0.0', () => {
    assert.equal(decideNextFeed('1.0.0', true, UPDATE_HOP), null);
  });

  it('returns null for a pre-floor version 0.7.7', () => {
    assert.equal(decideNextFeed('0.7.7', true, UPDATE_HOP), null);
  });

  it('returns null when no hop is configured (1.0.0+ builds)', () => {
    assert.equal(decideNextFeed('0.8.0', true, null), null);
  });
});
