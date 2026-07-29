import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldSyncScenes } from '@/lib/scenes-catalog-client';
import type { RemoteScene } from '@/types';

const scene: RemoteScene = {
  id: 'scene-1',
  title: 'Review report',
  titleEn: 'Review report',
  prompt: 'Review this report',
  promptEn: 'Review this report',
  agent: 'general',
  enabled: true,
};

test('preserves cached scenes when the remote catalog is empty', () => {
  assert.equal(shouldSyncScenes([]), false);
  assert.equal(shouldSyncScenes([scene]), true);
});
