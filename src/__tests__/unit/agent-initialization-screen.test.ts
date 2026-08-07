import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const providerSource = readFileSync('src/components/layout/AgentInitProvider.tsx', 'utf8');
const screenSource = readFileSync('src/components/layout/AgentInitializationScreen.tsx', 'utf8');

test('keeps the application unmounted until agent initialization completes', () => {
  assert.match(providerSource, /if \(state\.status !== 'done'\)/);
  assert.match(providerSource, /return <AgentInitializationScreen state=\{state\} onRetry=\{retry\} \/>/);
  assert.match(providerSource, /return <>\{children\}<\/>/);
});

test('renders first-time skill activation as a full-screen startup state instead of a modal', () => {
  assert.match(screenSource, /<main className="flex min-h-screen/);
  assert.match(screenSource, /state\.status === 'activating'/);
  assert.match(screenSource, /agents\.downloadingSkills/);
  assert.doesNotMatch(screenSource, /\bDialog(?:Content|Header|Title|Description)?\b/);
});
