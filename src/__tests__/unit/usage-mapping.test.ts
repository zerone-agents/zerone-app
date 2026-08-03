import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { handleRuntimeEvent, toTokenUsage } from '../../hooks/runtime-event-handlers';
import type { AgentRuntimeEvent, TokenUsage } from '../../types';

describe('toTokenUsage', () => {
  it('uses total_input_tokens when present', () => {
    const usage = toTokenUsage({
      input_tokens: 100,
      output_tokens: 50,
      total_input_tokens: 250,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 5,
    });
    assert.equal(usage.totalInputTokens, 250);
    assert.equal(usage.inputTokens, 100);
    assert.equal(usage.outputTokens, 50);
    assert.equal(usage.cacheReadTokens, 10);
    assert.equal(usage.cacheCreationTokens, 5);
  });

  it('falls back to input + cache_read + cache_creation when total_input_tokens absent', () => {
    const usage = toTokenUsage({
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 5,
    });
    assert.equal(usage.totalInputTokens, 115);
  });

  it('defaults missing fields to 0', () => {
    const usage = toTokenUsage({});
    assert.equal(usage.inputTokens, 0);
    assert.equal(usage.outputTokens, 0);
    assert.equal(usage.totalInputTokens, 0);
    assert.equal(usage.cacheReadTokens, 0);
    assert.equal(usage.cacheCreationTokens, 0);
  });
});

describe('handleRuntimeEvent usage case', () => {
  it('invokes onUsage with mapped TokenUsage', () => {
    const captured: TokenUsage[] = [];
    const event: AgentRuntimeEvent = {
      type: 'usage',
      data: JSON.stringify({
        input_tokens: 200,
        output_tokens: 80,
        total_input_tokens: 400,
        cache_read_input_tokens: 20,
        cache_creation_input_tokens: 0,
      }),
    };
    handleRuntimeEvent(event, '', new Map(), {
      onText: () => {},
      onReasoning: () => {},
      onToolUse: () => {},
      onToolResult: () => {},
      onToolOutput: () => {},
      onToolProgress: () => {},
      onCompact: () => {},
      onStatus: () => {},
      onPermissionRequest: () => {},
      onToolTimeout: () => {},
      onModeChanged: () => {},
      onTaskUpdate: () => {},
      onKeepAlive: () => {},
      onError: () => {},
      onUsage: (u) => captured.push(u),
    });
    assert.equal(captured.length, 1);
    assert.equal(captured[0].totalInputTokens, 400);
    assert.equal(captured[0].outputTokens, 80);
  });

  it('ignores malformed usage payload', () => {
    let called = false;
    handleRuntimeEvent({ type: 'usage', data: 'not-json' }, '', new Map(), {
      onText: () => {}, onReasoning: () => {}, onToolUse: () => {}, onToolResult: () => {},
      onToolOutput: () => {}, onToolProgress: () => {}, onCompact: () => {}, onStatus: () => {},
      onPermissionRequest: () => {}, onToolTimeout: () => {}, onModeChanged: () => {},
      onTaskUpdate: () => {}, onKeepAlive: () => {}, onError: () => {},
      onUsage: () => { called = true; },
    });
    assert.equal(called, false);
  });
});
