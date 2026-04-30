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
  createdAt: number;
  timeoutId: ReturnType<typeof setTimeout>;
}

const QUESTION_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

// Use globalThis to ensure the Map is shared across module instances
const GLOBAL_KEY = '__yione_pending_questions__';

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
  options?: string[]
): { questionId: string; promise: Promise<string> } {
  const map = getQuestionsMap();
  const questionId = `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  console.log(`  [registry] Question registered: ${questionId}`)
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
export function getPendingQuestions(): Array<{ questionId: string; question: string; options?: string[] }> {
  const map = getQuestionsMap();
  return Array.from(map.entries()).map(([id, entry]) => ({
    questionId: id,
    question: entry.question,
    options: entry.options,
  }));
}

/**
 * Clear all pending questions (e.g., on session end).
 */
export function clearPendingQuestions(): void {
  const map = getQuestionsMap();
  for (const [id, entry] of map.entries()) {
    clearTimeout(entry.timeoutId);
    entry.reject(new Error('Session ended'));
  }
  map.clear();
}
