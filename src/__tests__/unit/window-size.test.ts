import assert from 'node:assert/strict';
import test from 'node:test';
import { isWindowBoundsVisible, normalizeWindowSize } from '../../../electron/window-size';

const minimum = { width: 1100, height: 720 };
const maximum = { width: 1600, height: 1000 };

test('normalizes persisted window sizes within the usable bounds', () => {
  assert.deepEqual(normalizeWindowSize({ width: 1279.6, height: 861.4 }, minimum, maximum), {
    width: 1280,
    height: 861,
  });
  assert.deepEqual(normalizeWindowSize({ width: 3000, height: 100 }, minimum, maximum), {
    width: 1600,
    height: 720,
  });
});

test('rejects invalid persisted window sizes', () => {
  assert.equal(normalizeWindowSize(null, minimum, maximum), null);
  assert.equal(normalizeWindowSize({ width: 'wide', height: 800 }, minimum, maximum), null);
});

test('recognizes saved window positions on an available display', () => {
  const displays = [{ x: 0, y: 0, width: 1600, height: 1000 }];
  assert.equal(isWindowBoundsVisible({ x: 100, y: 100, width: 1200, height: 800 }, displays), true);
  assert.equal(isWindowBoundsVisible({ x: 2000, y: 100, width: 1200, height: 800 }, displays), false);
});
