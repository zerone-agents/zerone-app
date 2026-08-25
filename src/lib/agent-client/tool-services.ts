import type { ToolContext } from '@zerone-agent/agent-sdk';
import type { AgentRuntimeEvent } from '@/types';
import { registerPendingQuestion, rejectPendingQuestion } from '../question-registry';

export type AgentToolServices = ToolContext['services'];

export function createAgentToolServices(
  askUser: AgentToolServices['askUser'] = null,
): AgentToolServices {
  return {
    askUser,
    findTool: { deferredTools: [], activatedTools: new Set() },
    config: new Map(),
    cron: null,
  };
}

export function createAskUserHandler(
  sessionId: string,
  emitRuntimeEvent: (event: AgentRuntimeEvent) => void,
): NonNullable<AgentToolServices['askUser']> {
  return async (question, questionOptions, allowMultiselect) => {
    const { questionId, promise } = registerPendingQuestion(
      question,
      questionOptions,
      sessionId,
    );

    try {
      emitRuntimeEvent({
        type: 'user_question',
        data: JSON.stringify({
          questionId,
          question,
          options: questionOptions,
          allow_multiselect: !!allowMultiselect,
        }),
      });
    } catch (err) {
      console.warn(`[agent-client] Failed to emit user_question (id: ${questionId}):`, err);
      rejectPendingQuestion(questionId);
      throw new Error('Session stream is no longer active');
    }

    try {
      return await promise;
    } finally {
      try {
        emitRuntimeEvent({
          type: 'question_resolved',
          data: JSON.stringify({ questionId }),
        });
      } catch (err) {
        console.warn(`[agent-client] Failed to emit question_resolved (id: ${questionId}):`, err);
      }
    }
  };
}
