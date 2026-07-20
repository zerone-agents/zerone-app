/**
 * Tests for update hop (checkpoint version) feed-switch logic.
 *
 * Run with: npm run test:unit
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { decideNextFeed, UPDATE_HOP } from '../../lib/update-hop';

describe('UPDATE_HOP', () => {
  it('is null in 1.0.0+ builds (gate disabled past the hop floor)', () => {
    assert.equal(UPDATE_HOP, null);
  });
});

describe('decideNextFeed', () => {
  // 1.0.0 ships with UPDATE_HOP = null, but decideNextFeed is a pure
  // function — exercise its branches by handing it a config directly.
  const hop = { floorVersion: '0.8.0', nextFeedUrl: 'https://example/next/' };

  it('returns the next feed URL at the floor version when DB is ready', () => {
    assert.equal(decideNextFeed('0.8.0', true, hop), hop.nextFeedUrl);
  });

  it('returns null when DB is not ready (do not switch feed yet)', () => {
    assert.equal(decideNextFeed('0.8.0', false, hop), null);
  });

  it('returns null for the post-floor version 1.0.0', () => {
    assert.equal(decideNextFeed('1.0.0', true, hop), null);
  });

  it('returns null for a pre-floor version 0.7.7', () => {
    assert.equal(decideNextFeed('0.7.7', true, hop), null);
  });

  it('returns null when no hop is configured (1.0.0+ builds)', () => {
    assert.equal(decideNextFeed('0.8.0', true, null), null);
  });
});
