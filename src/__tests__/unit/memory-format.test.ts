import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

/* eslint-disable @typescript-eslint/no-require-imports */
const { renderSnapshot, MEMORY_LIMIT, USER_LIMIT, WORKING_MEMORY_LIMIT } = require('../../lib/memory/format') as typeof import('../../lib/memory/format');

describe('constants', () => {
  it('MEMORY_LIMIT is 2200', () => {
    assert.equal(MEMORY_LIMIT, 2200);
  });

  it('USER_LIMIT is 1375', () => {
    assert.equal(USER_LIMIT, 1375);
  });

  it('WORKING_MEMORY_LIMIT is 22000', () => {
    assert.equal(WORKING_MEMORY_LIMIT, 22000);
  });
});

describe('renderSnapshot', () => {
  it('includes agent name in both sections', () => {
    const result = renderSnapshot('main', '- 条目1\n- 条目2', '偏好1');
    assert.match(result, /agent="main"/);
    assert.match(result, /<memory/);
    assert.match(result, /<user_profile/);
    assert.match(result, /<working_memory/);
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

  it('renders working memory section', () => {
    const result = renderSnapshot('test', '', '', '- 近期任务');
    assert.match(result, /近期任务/);
    assert.match(result, /<working_memory/);
  });

  it('shows (empty) for empty sections', () => {
    const result = renderSnapshot('main', '', '');
    const emptyMatches = result.match(/\(empty\)/g);
    assert.equal(emptyMatches?.length, 3);
  });

  it('shows correct capacity percentage', () => {
    const content = 'x'.repeat(1100);
    const result = renderSnapshot('main', content, '');
    assert.match(result, /50%/);
  });

  it('shows 0% for empty content', () => {
    const result = renderSnapshot('main', '', '');
    assert.match(result, /0%/);
  });

  it('shows 100% when at limit', () => {
    const content = 'x'.repeat(2200);
    const result = renderSnapshot('main', content, '');
    assert.match(result, /100%/);
  });

  it('wraps in <memories> tag', () => {
    const result = renderSnapshot('main', '- 条目1', '偏好1');
    assert.match(result, /^<memories>/);
    assert.match(result, /<\/memories>$/);
  });
});
