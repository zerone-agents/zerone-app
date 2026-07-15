/**
 * Question Registry - Manages pending user questions from AskUserQuestion tool
 * 
 * Handles the question → answer flow:
 * 1. SDK calls questionHandler with a question
 * 2. Handler registers the question and returns a Promise
 * 3. Frontend displays the question UI
 * 4. User provides an answer
 * 5. Registry resolves the Promise with the answer
 */

interface PendingQuestion {
  resolve: (answer: string) => void;
  reject: (error: Error) => void;
  question: string;
  options?: string[];
  sessionId: string;
  createdAt: number;
  timeoutId: ReturnType<typeof setTimeout>;
}

const QUESTION_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

// Use globalThis to ensure the Map is shared across module instances
const GLOBAL_KEY = '__zerone_pending_questions__';

function getQuestionsMap(): Map<string, PendingQuestion> {
  const globalObj = globalThis as Record<string, unknown>;
  if (!globalObj[GLOBAL_KEY]) {
    globalObj[GLOBAL_KEY] = new Map<string, PendingQuestion>();
  }
  return globalObj[GLOBAL_KEY] as Map<string, PendingQuestion>;
}

/**
 * Register a new pending question.
 * Returns a question ID and a Promise that resolves when the user answers.
 */
export function registerPendingQuestion(
  question: string,
  options: string[] | undefined,
  sessionId: string,
): { questionId: string; promise: Promise<string> } {
  const map = getQuestionsMap();
  const questionId = `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  console.log(`  [registry] Question registered: ${questionId} (session: ${sessionId})`)
  console.log(`  [registry] Pending questions: ${map.size + 1}`)

  const promise = new Promise<string>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      if (map.has(questionId)) {
        console.warn(`[question-registry] Question ${questionId} timed out after ${QUESTION_TIMEOUT_MS / 1000}s`);
        reject(new Error('Question timed out - no response from user'));
        map.delete(questionId);
      }
    }, QUESTION_TIMEOUT_MS);

    map.set(questionId, {
      resolve,
      reject,
      question,
      options,
      sessionId,
      createdAt: Date.now(),
      timeoutId,
    });
  });

  return { questionId, promise };
}

/**
 * Resolve a pending question with the user's answer.
 * Returns true if the question was found and resolved, false otherwise.
 */
export function resolvePendingQuestion(questionId: string, answer: string): boolean {
  const map = getQuestionsMap();
  const entry = map.get(questionId);
  
  if (!entry) {
    console.warn(`[question-registry] Question ${questionId} not found`);
    return false;
  }

  clearTimeout(entry.timeoutId);
  console.log(`  [registry] Question resolved: ${questionId}`)
  console.log(`  [registry] Answer: ${answer}`)
  entry.resolve(answer);
  map.delete(questionId);
  return true;
}

/**
 * Reject a single pending question (user dismissed).
 * Returns true if the question was found and rejected.
 */
export function rejectPendingQuestion(questionId: string): boolean {
  const map = getQuestionsMap();
  const entry = map.get(questionId);

  if (!entry) return false;

  clearTimeout(entry.timeoutId);
  entry.reject(new Error('User dismissed the question'));
  map.delete(questionId);
  return true;
}

/**
 * Get all pending questions (for UI display).
 */
export function getPendingQuestions(sessionId?: string): Array<{ questionId: string; question: string; options?: string[] }> {
  const map = getQuestionsMap();
  return Array.from(map.entries())
    .filter(([, entry]) => !sessionId || entry.sessionId === sessionId)
    .map(([id, entry]) => ({
      questionId: id,
      question: entry.question,
      options: entry.options,
    }));
}

/**
 * Reject all pending questions belonging to a session (e.g. on stream end).
 * Returns the number of questions rejected.
 */
export function rejectPendingQuestionsForSession(sessionId: string): number {
  const map = getQuestionsMap();
  let count = 0;
  for (const [id, entry] of map.entries()) {
    if (entry.sessionId === sessionId) {
      clearTimeout(entry.timeoutId);
      entry.reject(new Error('Session ended'));
      map.delete(id);
      count++;
    }
  }
  if (count > 0) {
    console.log(`[question-registry] Rejected ${count} pending question(s) for session ${sessionId}`);
  }
  return count;
}

/**
 * Clear all pending questions (e.g., on session end).
 */
export function clearPendingQuestions(): void {
  const map = getQuestionsMap();
  for (const [, entry] of map.entries()) {
    clearTimeout(entry.timeoutId);
    entry.reject(new Error('Session ended'));
  }
  map.clear();
}
