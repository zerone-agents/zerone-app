import { useState, useCallback, useEffect } from 'react';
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

export function useChatQuestions(sessionId: string): UseChatQuestionsReturn {
  const [pendingQuestions, setPendingQuestions] = useState<PendingQuestion[]>(() => {
    const existing = getSnapshot(sessionId);
    return existing?.pendingQuestions && existing.pendingQuestions.length > 0
      ? existing.pendingQuestions
      : [];
  });
  const [answeredQuestionCount, setAnsweredQuestionCount] = useState(0);

  useEffect(() => {
    const handleUserQuestion = (event: CustomEvent) => {
      const { questionId, question, options, multiSelect } = event.detail;
      setPendingQuestions((prev) => [...prev, { questionId, question, options, multiSelect }]);
    };

    window.addEventListener('user-question', handleUserQuestion as EventListener);
    return () => {
      window.removeEventListener('user-question', handleUserQuestion as EventListener);
    };
  }, [sessionId]);

  const handleAnswerQuestion = useCallback(async (questionId: string, answer: string) => {
    setPendingQuestions((prev) => prev.filter((q) => q.questionId !== questionId));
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
    setPendingQuestions((prev) => prev.filter((q) => q.questionId !== questionId));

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
    setPendingQuestions((prev) => prev.filter((q) => q.questionId !== questionId));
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
