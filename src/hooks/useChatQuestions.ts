import { useState, useCallback } from 'react';
import { getSnapshot } from '@/lib/stream-session-manager';
import type { SessionStreamSnapshot } from '@/types';

interface PendingQuestion {
  questionId: string;
  question: string;
  options?: string[];
  multiSelect?: boolean;
}

interface UseChatQuestionsReturn {
  pendingQuestions: PendingQuestion[];
  answeredQuestionCount: number;
  handleAnswerQuestion: (questionId: string, answer: string) => Promise<void>;
  handleDismissQuestion: (questionId: string) => Promise<void>;
  handleGoBack: (questionId: string) => Promise<void>;
}

export function useChatQuestions(
  sessionId: string,
  pendingQuestions: PendingQuestion[],
): UseChatQuestionsReturn {
  const [answeredQuestionCount, setAnsweredQuestionCount] = useState(0);

  const handleAnswerQuestion = useCallback(async (questionId: string, answer: string) => {
    setAnsweredQuestionCount((c) => c + 1);

    const snap = getSnapshot(sessionId);
    if (snap?.pendingQuestions) {
      const updated = snap.pendingQuestions.filter((q) => q.questionId !== questionId);
      (snap as Partial<SessionStreamSnapshot>).pendingQuestions = updated;
    }

    try {
      await fetch('/api/chat/question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId, answer }),
      });
    } catch (error) {
      console.error('[ChatView] Failed to answer question:', error);
    }
  }, [sessionId]);

  const handleDismissQuestion = useCallback(async (questionId: string) => {
    const snap = getSnapshot(sessionId);
    if (snap?.pendingQuestions) {
      (snap as Partial<SessionStreamSnapshot>).pendingQuestions = snap.pendingQuestions.filter((q) => q.questionId !== questionId);
    }

    try {
      await fetch('/api/chat/question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId, dismiss: true }),
      });
    } catch (error) {
      console.error('[ChatView] Failed to dismiss question:', error);
    }
  }, [sessionId]);

  const handleGoBack = useCallback(async (questionId: string) => {
    setAnsweredQuestionCount((c) => Math.max(0, c - 1));

    const snap = getSnapshot(sessionId);
    if (snap?.pendingQuestions) {
      (snap as Partial<SessionStreamSnapshot>).pendingQuestions = snap.pendingQuestions.filter((q) => q.questionId !== questionId);
    }

    try {
      await fetch('/api/chat/question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId, answer: '__BACK__' }),
      });
    } catch (error) {
      console.error('[ChatView] Failed to go back:', error);
    }
  }, [sessionId]);

  return {
    pendingQuestions,
    answeredQuestionCount,
    handleAnswerQuestion,
    handleDismissQuestion,
    handleGoBack,
  };
}
