import type { ToolContext } from '@zerone-agent/open-agent-sdk';
import type { SSEEvent } from '@/types';
import { registerPendingQuestion, rejectPendingQuestion } from '../question-registry';

export type AgentToolServices = ToolContext['services'];

export function createAgentToolServices(
  askUser: AgentToolServices['askUser'] = null,
): AgentToolServices {
  const mailboxes = new Map<
    string,
    ReturnType<AgentToolServices['messaging']['read']>
  >();

  return {
    team: { teams: new Map(), counter: 0 },
    messaging: {
      send(to, message) {
        const mailbox = mailboxes.get(to) ?? [];
        mailbox.push(message);
        mailboxes.set(to, mailbox);
      },
      read(agentName) {
        const mailbox = mailboxes.get(agentName) ?? [];
        mailboxes.set(agentName, []);
        return mailbox;
      },
      broadcast(message) {
        for (const [agentName, mailbox] of mailboxes) {
          mailbox.push({ ...message, to: agentName });
        }
      },
      clear() {
        mailboxes.clear();
      },
    },
    askUser,
    toolSearch: { deferredTools: [] },
    plan: { active: false, currentPlan: null },
    config: new Map(),
  };
}

export function createAskUserHandler(
  sessionId: string,
  emitSSE: (event: SSEEvent) => void,
): NonNullable<AgentToolServices['askUser']> {
  return async (question, questionOptions, allowMultiselect) => {
    const { questionId, promise } = registerPendingQuestion(
      question,
      questionOptions,
      sessionId,
    );

    try {
      emitSSE({
        type: 'user_question',
        data: JSON.stringify({
          questionId,
          question,
          options: questionOptions,
          allow_multiselect: !!allowMultiselect,
        }),
      });
    } catch (err) {
      console.warn(`[agent-client] Failed to send user_question SSE (id: ${questionId}):`, err);
      rejectPendingQuestion(questionId);
      throw new Error('Session stream is no longer active');
    }

    try {
      return await promise;
    } finally {
      try {
        emitSSE({
          type: 'question_resolved',
          data: JSON.stringify({ questionId }),
        });
      } catch (err) {
        console.warn(`[agent-client] Failed to send question_resolved SSE (id: ${questionId}):`, err);
      }
    }
  };
}
