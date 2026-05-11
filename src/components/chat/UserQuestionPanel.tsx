'use client';

import { useState, useMemo } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { translate, type Locale, type TranslationKey } from '@/i18n';

const CJK_RANGE = /[\u4e00-\u9fff\u3400-\u4dbf\u3000-\u303f\uff00-\uffef]/;

function detectLocale(text: string): Locale {
  const cjk = (text.match(CJK_RANGE) || []).length;
  return cjk > 0 ? 'zh' : 'en';
}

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
  const qt = useMemo(() => {
    const locale = detectLocale(q.question);
    return (key: TranslationKey) => translate(locale, key);
  }, [q.question]);
  const [value, setValue] = useState('');

  const submit = () => {
    const trimmed = value.trim();
    if (trimmed) onAnswer(q.questionId, trimmed);
  };

  return (
    <div className="flex items-center gap-2">
      <Input
        type="text"
        placeholder={qt('userQuestion.placeholder')}
        className="text-xs flex-1"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        autoFocus
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
        }}
      />
      <Button size="sm" onClick={submit} disabled={!value.trim()}>
        {qt('userQuestion.submit')}
      </Button>
      {hasPrevious && onGoBack && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => onGoBack(q.questionId)}
          className="text-muted-foreground"
        >
          {qt('userQuestion.back')}
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onDismiss(q.questionId)}
        className="text-muted-foreground"
      >
        {qt('userQuestion.exit')}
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
  const qt = useMemo(() => {
    const locale = detectLocale(q.question);
    return (key: TranslationKey) => translate(locale, key);
  }, [q.question]);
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
          {qt('userQuestion.other')}
        </Button>
        {hasPrevious && onGoBack && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onGoBack(q.questionId)}
            className="text-muted-foreground"
          >
            {qt('userQuestion.back')}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onDismiss(q.questionId)}
          className="ml-auto text-muted-foreground"
        >
          {qt('userQuestion.exit')}
        </Button>
      </div>
      {showOther && (
        <div className="flex items-center gap-2">
          <Input
            type="text"
            placeholder={qt('userQuestion.placeholder')}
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
            {qt('userQuestion.submit')}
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
