import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validatePreviewSource, PREVIEW_SOURCE_MAX_BYTES } from '../../lib/preview-limits';
import { preflightPreviewSource } from '../../lib/preview-source-preflight';

describe('preview source limit', () => {
  it('accepts files through the 10 MiB boundary', () => {
    assert.equal(PREVIEW_SOURCE_MAX_BYTES, 10 * 1024 * 1024);
    assert.doesNotThrow(() => validatePreviewSource(PREVIEW_SOURCE_MAX_BYTES));
  });
  it('rejects oversized or invalid sizes before loading the file', () => {
    for (const size of [PREVIEW_SOURCE_MAX_BYTES + 1, -1, Infinity, NaN]) {
      assert.throws(() => validatePreviewSource(size));
    }
  });
  it('rejects HLS playlists disguised as local media while allowing text inspection', async () => {
    const playlist = Buffer.from('\ufeff  #EXTM3U\nhttps://example.com/segment.ts');
    await assert.rejects(preflightPreviewSource('video.mp4', playlist), /playlist/i);
    await assert.rejects(preflightPreviewSource('audio.mp3', playlist), /playlist/i);
    await preflightPreviewSource('playlist.txt', playlist);
  });
});
