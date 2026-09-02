import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSummarySystemPrompt, buildSummaryUserPrompt } from '../../lib/memory/summary';
import { buildDreamingSystemPrompt } from '../../lib/dreaming/dream-prompt';
import { DEFAULT_GLOBAL_DREAM_PROMPT, type DreamPromptInput } from '../../lib/dreaming/dream-types';

const dreamInput: DreamPromptInput = {
  systemPrompt: DEFAULT_GLOBAL_DREAM_PROMPT,
  memorySnapshot: '',
  userSnapshot: '',
  recentMessages: '',
  stats: {
    memory: { used: 0, limit: 20_000, percentage: 0 },
    user: { used: 0, limit: 10_000, percentage: 0 },
  },
};

test('Summary asks for short atomic memories instead of task reports', () => {
  const systemPrompt = buildSummarySystemPrompt('existing memory');
  const userPrompt = buildSummaryUserPrompt('/workspace', 'new messages');

  for (const prompt of [systemPrompt, userPrompt]) {
    assert.match(prompt, /单主题|一个可独立检索/);
    assert.match(prompt, /1–3 句/);
    assert.match(prompt, /500 个加权字符/);
    assert.match(prompt, /报告/);
  }
  assert.match(systemPrompt, /PR\/commit\/tag\/日期/);
});

test('Dreaming repairs verbose memories without merging unrelated topics', () => {
  const prompt = buildDreamingSystemPrompt(dreamInput);

  assert.match(prompt, /超过 500 个加权字符的既有条目/);
  assert.match(prompt, /无需逐条复述应原样保留的记忆/);
  assert.match(prompt, /不要为了压缩条目数量而合并不同主题/);
  assert.match(prompt, /PR\/commit\/tag\/日期/);
});
