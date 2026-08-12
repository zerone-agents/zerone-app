import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('working status shimmer visibility', () => {
  it('keeps the last known visible shimmer implementation', () => {
    const source = readFileSync(new URL('../../components/ai-elements/shimmer.tsx', import.meta.url), 'utf8');

    assert.match(
      source,
      /color-mix\(in_srgb,var\(--color-foreground\)_80%,var\(--color-muted-foreground\)\)/,
    );
    assert.match(source, /spread = 4/);
    assert.match(source, /animate=\{\{ backgroundPosition: "0% center" \}\}/);
    assert.match(source, /initial=\{\{ backgroundPosition: "100% center" \}\}/);
  });
});
