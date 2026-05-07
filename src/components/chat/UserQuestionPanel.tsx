'use client';

import { useState } from 'react';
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
  onGoBack?: (questionId: string) => void;
  hasPrevious?: boolean;
}

function FreeTextQuestion({ q, onAnswer, onDismiss, onGoBack, hasPrevious }: {
  q: PendingQuestion;
  onAnswer: (questionId: string, answer: string) => void;
  onDismiss: (questionId: string) => void;
  onGoBack?: (questionId: string) => void;
  hasPrevious?: boolean;
}) {
  const [value, setValue] = useState('');

  const submit = () => {
    const trimmed = value.trim();
    if (trimmed) onAnswer(q.questionId, trimmed);
  };

  return (
    <div className="flex items-center gap-2">
      <Input
        type="text"
        placeholder="输入你的回答 / Type your answer..."
        className="text-xs flex-1"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        autoFocus
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
        }}
      />
      <Button size="sm" onClick={submit} disabled={!value.trim()}>
        提交 / Submit
      </Button>
      {hasPrevious && onGoBack && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => onGoBack(q.questionId)}
          className="text-muted-foreground"
        >
          上一题 / Back
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onDismiss(q.questionId)}
        className="text-muted-foreground"
      >
        退出 / Exit
      </Button>
    </div>
  );
}

function OptionsQuestion({ q, onAnswer, onDismiss, onGoBack, hasPrevious }: {
  q: PendingQuestion;
  onAnswer: (questionId: string, answer: string) => void;
  onDismiss: (questionId: string) => void;
  onGoBack?: (questionId: string) => void;
  hasPrevious?: boolean;
}) {
  const [showOther, setShowOther] = useState(false);
  const [otherValue, setOtherValue] = useState('');

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {q.options!.map((opt) => (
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
          variant="outline"
          size="sm"
          onClick={() => setShowOther(!showOther)}
          className={showOther ? 'border-primary bg-primary/10 text-primary' : ''}
        >
          其他 / Other
        </Button>
        {hasPrevious && onGoBack && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onGoBack(q.questionId)}
            className="text-muted-foreground"
          >
            上一题 / Back
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onDismiss(q.questionId)}
          className="ml-auto text-muted-foreground"
        >
          退出 / Exit
        </Button>
      </div>
      {showOther && (
        <div className="flex items-center gap-2">
          <Input
            type="text"
            placeholder="输入你的回答 / Type your answer..."
            className="text-xs flex-1"
            value={otherValue}
            onChange={(e) => setOtherValue(e.target.value)}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter' && otherValue.trim()) {
                onAnswer(q.questionId, otherValue.trim());
              }
            }}
          />
          <Button
            size="sm"
            onClick={() => {
              if (otherValue.trim()) onAnswer(q.questionId, otherValue.trim());
            }}
            disabled={!otherValue.trim()}
          >
            提交 / Submit
          </Button>
        </div>
      )}
    </div>
  );
}

export function UserQuestionPanel({ questions, onAnswer, onDismiss, onGoBack, hasPrevious }: UserQuestionPanelProps) {
  if (questions.length === 0) return null;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-2">
      {questions.map((q) => (
        <Alert key={q.questionId} className="gap-3 bg-card px-4 py-3">
          <div className="col-start-2 space-y-2">
            <p className="text-sm font-medium leading-snug">{q.question}</p>
            {q.options && q.options.length > 0 ? (
              <OptionsQuestion q={q} onAnswer={onAnswer} onDismiss={onDismiss} onGoBack={onGoBack} hasPrevious={hasPrevious} />
            ) : (
              <FreeTextQuestion q={q} onAnswer={onAnswer} onDismiss={onDismiss} onGoBack={onGoBack} hasPrevious={hasPrevious} />
            )}
          </div>
        </Alert>
      ))}
    </div>
  );
}
