import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatMemoryRecordProjection, memoryUpdatedDate } from '../../lib/memory/record-format';

describe('memory record date formatting', () => {
  it('extracts a stable calendar date from SQLite and ISO timestamps', () => {
    assert.equal(memoryUpdatedDate('2026-09-03 01:02:03'), '2026-09-03');
    assert.equal(memoryUpdatedDate('2026-09-03T01:02:03Z'), '2026-09-03');
  });

  it('adds the updated date to English and Chinese record projections', () => {
    assert.equal(
      formatMemoryRecordProjection('Use TypeScript', 75, '2026-09-03 01:02:03'),
      'Use TypeScript (Importance: High) [Updated: 2026-09-03]',
    );
    assert.equal(
      formatMemoryRecordProjection('使用 TypeScript', 75, '2026-09-03 01:02:03', 'zh'),
      '使用 TypeScript （重要度：高） ［更新于：2026-09-03］',
    );
  });

  it('omits date metadata when legacy input has no timestamp', () => {
    assert.equal(formatMemoryRecordProjection('Use TypeScript', 50, ''), 'Use TypeScript (Importance: Medium)');
  });
});
