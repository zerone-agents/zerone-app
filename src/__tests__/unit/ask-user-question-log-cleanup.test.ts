import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const agentClientSource = readFileSync('src/lib/agent-client.ts', 'utf8');
const questionRegistrySource = readFileSync('src/lib/question-registry.ts', 'utf8');

test('AskUserQuestion lifecycle does not emit routine logs', () => {
  assert.doesNotMatch(agentClientSource, /ASKUSERQUESTION HANDLER TRIGGERED/);
  assert.doesNotMatch(agentClientSource, /USER ANSWER RECEIVED/);
  assert.doesNotMatch(questionRegistrySource, /\[registry\] Question registered/);
  assert.doesNotMatch(questionRegistrySource, /\[registry\] Question resolved/);
});
