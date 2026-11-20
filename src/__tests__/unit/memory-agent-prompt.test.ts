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
    assert.match(prompt, /independently retrievable/);
    assert.match(prompt, /1–3 sentences/);
    assert.match(prompt, /500 weighted characters/);
    assert.match(prompt, /report/);
  }
  assert.match(systemPrompt, /PRs, commits, tags, or dates/);
  assert.match(systemPrompt, /Retain durable facts unique to this workspace/);
});

test('Dreaming repairs verbose memories without merging unrelated topics', () => {
  const prompt = buildDreamingSystemPrompt(dreamInput);

  assert.match(prompt, /500 weighted characters/);
  assert.match(prompt, /Shorten older verbose records/);
  assert.match(prompt, /never merge unrelated topics/);
  assert.match(prompt, /PRs, commits, tags, or dates/);
});
