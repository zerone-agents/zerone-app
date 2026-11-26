import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PreviewArchiveBudget } from '../../lib/preview-archive-budget';

describe('preview archive resource budget', () => {
  it('enforces the actual expanded bytes per entry and in total', () => {
    const budget = new PreviewArchiveBudget({ maxEntries: 3, maxEntryBytes: 5, maxTotalBytes: 8, maxDepth: 2 });
    const first = budget.startEntry(0);
    first.addBytes(5);
    const second = budget.startEntry(1);
    second.addBytes(3);
    assert.throws(() => second.addBytes(1), /total/i);
    assert.throws(() => first.addBytes(1));
  });
  it('limits nested depth and counts entries across nested archives', () => {
    const budget = new PreviewArchiveBudget({ maxEntries: 2, maxEntryBytes: 5, maxTotalBytes: 10, maxDepth: 2 });
    budget.startEntry(0);
    budget.startEntry(2);
    assert.throws(() => budget.startEntry(0), /entries/i);
    const another = new PreviewArchiveBudget({ maxEntries: 2, maxEntryBytes: 5, maxTotalBytes: 10, maxDepth: 2 });
    assert.throws(() => another.startEntry(3), /depth/i);
  });
  it('rejects invalid byte counts and prevents continuing after rejection', () => {
    const budget = new PreviewArchiveBudget({ maxEntries: 2, maxEntryBytes: 5, maxTotalBytes: 10, maxDepth: 2 });
    const entry = budget.startEntry(0);
    assert.throws(() => entry.addBytes(-1));
    assert.throws(() => budget.startEntry(0));
  });
});
