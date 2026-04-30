'use client';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface PendingQuestion {
  questionId: string;
  question: string;
  options?: string[];
}

interface UserQuestionPanelProps {
  questions: PendingQuestion[];
  onAnswer: (questionId: string, answer: string) => void;
  onDismiss: (questionId: string) => void;
}

export function UserQuestionPanel({ questions, onAnswer, onDismiss }: UserQuestionPanelProps) {
  if (questions.length === 0) return null;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-2">
      {questions.map((q) => (
        <Alert key={q.questionId} className="gap-3 bg-card px-4 py-3">
          <div className="col-start-2 space-y-2">
            <p className="text-sm font-medium leading-snug">{q.question}</p>
            {q.options && q.options.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {q.options.map((opt) => (
                  <Button
                    key={opt}
                    variant="outline"
                    size="sm"
                    onClick={() => onAnswer(q.questionId, opt)}
                  >
                    {opt}
                  </Button>
                ))}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onDismiss(q.questionId)}
                  className="ml-auto text-muted-foreground"
                >
                  Exit
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Input
                  type="text"
                  placeholder="Type your answer..."
                  className="text-xs flex-1"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const val = (e.target as HTMLInputElement).value.trim();
                      if (val) onAnswer(q.questionId, val);
                    }
                  }}
                />
                <Button size="sm" onClick={() => {
                  const el = document.querySelector<HTMLInputElement>(`input[data-qid="${q.questionId}"]`);
                  const val = el?.value?.trim();
                  if (val) onAnswer(q.questionId, val);
                }}>
                  Submit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onDismiss(q.questionId)}
                  className="text-muted-foreground"
                >
                  Exit
                </Button>
              </div>
            )}
          </div>
        </Alert>
      ))}
    </div>
  );
}
