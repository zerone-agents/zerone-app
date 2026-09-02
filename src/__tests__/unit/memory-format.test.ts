import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

/* eslint-disable @typescript-eslint/no-require-imports */
const { renderSnapshot, MEMORY_LIMIT, USER_LIMIT } = require('../../lib/memory/format') as typeof import('../../lib/memory/format');
const { normalizeMemoryContent, totalWeightedMemoryLength, weightedMemoryLength } = require('../../lib/memory/length') as typeof import('../../lib/memory/length');

describe('constants', () => {
  it('MEMORY_LIMIT is 22000', () => {
    assert.equal(MEMORY_LIMIT, 22000);
  });

  it('USER_LIMIT is 1375', () => {
    assert.equal(USER_LIMIT, 1375);
  });
});

describe('weightedMemoryLength', () => {
  it('counts ASCII as one and other Unicode code points as two', () => {
    assert.equal(weightedMemoryLength('abc中文🙂'), 9);
  });

  it('normalizes persisted content and totals multiple records consistently', () => {
    assert.equal(normalizeMemoryContent('  memory\n'), 'memory');
    assert.equal(totalWeightedMemoryLength(['abc', '中文']), 7);
  });
});

describe('renderSnapshot', () => {
  it('uses <global_memory> tag without agent attribute', () => {
    const result = renderSnapshot('main', '- 条目1\n- 条目2', '偏好1');
    assert.match(result, /<global_memory/);
    assert.doesNotMatch(result, /<memory /);
    assert.doesNotMatch(result, /agent="/);
  });

  it('uses <user_profile> tag without agent attribute', () => {
    const result = renderSnapshot('main', '- 条目1\n- 条目2', '偏好1');
    assert.match(result, /<user_profile/);
    assert.doesNotMatch(result, /agent="/);
  });

  it('renders memory section with content', () => {
    const result = renderSnapshot('test', '- 条目1\n- 条目2', '');
    assert.match(result, /条目1/);
    assert.match(result, /条目2/);
  });

  it('renders user section with content', () => {
    const result = renderSnapshot('test', '', '- 偏好1\n- 偏好2');
    assert.match(result, /偏好1/);
    assert.match(result, /偏好2/);
  });

  it('shows (empty) for empty sections', () => {
    const result = renderSnapshot('main', '', '');
    const emptyMatches = result.match(/\(empty\)/g);
    assert.equal(emptyMatches?.length, 2);
  });

  it('shows correct capacity percentage', () => {
    const content = '中'.repeat(5500);
    const result = renderSnapshot('main', content, '');
    assert.match(result, /50%/);
    assert.match(result, /chars="11000\/22000"/);
  });

  it('shows 0% for empty content', () => {
    const result = renderSnapshot('main', '', '');
    assert.match(result, /0%/);
  });

  it('shows 100% when at limit', () => {
    const content = 'x'.repeat(22000);
    const result = renderSnapshot('main', content, '');
    assert.match(result, /100%/);
  });

  it('wraps in <memories> tag', () => {
    const result = renderSnapshot('main', '- 条目1', '偏好1');
    assert.match(result, /^<memories>/);
    assert.match(result, /<\/memories>$/);
  });

  it('includes workspace_memory section when provided', () => {
    const result = renderSnapshot('main', '- 条目', '偏好', '- 工作区条目');
    assert.match(result, /<workspace_memory/);
    assert.match(result, /工作区条目/);
  });
});
