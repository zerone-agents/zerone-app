import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  createAgentToolServices,
  createAskUserHandler,
} from '../../lib/agent-client/tool-services';
import {
  clearPendingQuestions,
  getPendingQuestions,
  resolvePendingQuestion,
} from '../../lib/question-registry';
import type { SSEEvent } from '@/types';

afterEach(() => {
  clearPendingQuestions();
});

test('creates isolated mutable services for each Agent', () => {
  const first = createAgentToolServices();
  const second = createAgentToolServices();

  first.team.counter = 3;
  first.plan.active = true;
  first.config.set('mode', 'first');
  first.toolSearch.deferredTools.push({
    name: 'FirstOnly',
    description: '',
    inputSchema: { type: 'object', properties: {} },
    async call() {
      return { type: 'tool_result', tool_use_id: '', content: '' };
    },
  });

  assert.equal(second.team.counter, 0);
  assert.equal(second.plan.active, false);
  assert.equal(second.config.has('mode'), false);
  assert.deepEqual(second.toolSearch.deferredTools, []);
});

test('routes concurrent AskUserQuestion calls to their own session services', async () => {
  const firstEvents: SSEEvent[] = [];
  const secondEvents: SSEEvent[] = [];
  const first = createAgentToolServices(createAskUserHandler('session-a', (event) => firstEvents.push(event)));
  const second = createAgentToolServices(createAskUserHandler('session-b', (event) => secondEvents.push(event)));

  const firstAnswer = first.askUser?.('First?', ['A', 'B']);
  const secondAnswer = second.askUser?.('Second?', ['C', 'D'], true);
  const firstQuestion = getPendingQuestions('session-a')[0];
  const secondQuestion = getPendingQuestions('session-b')[0];

  assert.ok(firstQuestion);
  assert.ok(secondQuestion);
  assert.equal(resolvePendingQuestion(firstQuestion.questionId, 'A'), true);
  assert.equal(resolvePendingQuestion(secondQuestion.questionId, 'D'), true);
  assert.equal(await firstAnswer, 'A');
  assert.equal(await secondAnswer, 'D');

  assert.deepEqual(firstEvents.map((event) => event.type), ['user_question', 'question_resolved']);
  assert.deepEqual(secondEvents.map((event) => event.type), ['user_question', 'question_resolved']);
  assert.equal(JSON.parse(firstEvents[0]?.data ?? '{}').question, 'First?');
  assert.equal(JSON.parse(secondEvents[0]?.data ?? '{}').question, 'Second?');
});
