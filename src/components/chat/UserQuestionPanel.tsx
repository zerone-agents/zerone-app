'use client';

import { useState, useMemo, type KeyboardEvent } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { translate, type Locale, type TranslationKey } from '@/i18n';
import type { PendingUserQuestion } from '@/types';

const CJK_RANGE = /[\u4e00-\u9fff\u3400-\u4dbf\u3000-\u303f\uff00-\uffef]/;

function detectLocale(text: string): Locale {
  const cjk = (text.match(CJK_RANGE) || []).length;
  return cjk > 0 ? 'zh' : 'en';
}

function preventSpaceSubmit(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === ' ' || event.key === 'Spacebar') event.preventDefault();
}

interface UserQuestionPanelProps {
  questions: PendingUserQuestion[];
  onAnswer: (questionId: string, answer: string) => void;
  onDismiss: (questionId: string) => void;
}

function FreeTextQuestion({ q, onAnswer, onDismiss }: {
  q: PendingUserQuestion;
  onAnswer: (questionId: string, answer: string) => void;
  onDismiss: (questionId: string) => void;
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
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          submit();
        }}
      />
      <Button size="sm" onClick={submit} onKeyDown={preventSpaceSubmit} disabled={!value.trim()}>
        {qt('userQuestion.submit')}
      </Button>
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

function OptionsQuestion({ q, onAnswer, onDismiss }: {
  q: PendingUserQuestion;
  onAnswer: (questionId: string, answer: string) => void;
  onDismiss: (questionId: string) => void;
}) {
  const qt = useMemo(() => {
    const locale = detectLocale(q.question);
    return (key: TranslationKey) => translate(locale, key);
  }, [q.question]);
  const multi = !!q.multiSelect;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showOther, setShowOther] = useState(false);
  const [otherValue, setOtherValue] = useState('');

  const toggleOption = (opt: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (multi) {
        if (next.has(opt)) next.delete(opt); else next.add(opt);
      } else {
        next.clear();
        next.add(opt);
      }
      return next;
    });
    setShowOther(false);
  };

  const handleSubmit = () => {
    const parts = Array.from(selected);
    if (showOther && otherValue.trim()) parts.push(otherValue.trim());
    if (parts.length === 0) return;
    onAnswer(q.questionId, parts.join(', '));
  };

  const canSubmit = showOther ? selected.size > 0 || !!otherValue.trim() : selected.size > 0;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {q.options!.map((opt) => {
          const isSelected = selected.has(opt.label);
          return (
            <Button
              key={opt.label}
              variant="outline"
              size="sm"
              onClick={() => toggleOption(opt.label)}
              className={cn(
                isSelected
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'border-border bg-background text-foreground hover:bg-muted',
                'h-auto min-h-8 whitespace-normal break-words text-left max-w-full'
              )}
            >
              {multi && (
                <span className="mr-1.5">{isSelected ? '☑' : '☐'}</span>
              )}
              <span className="flex flex-col select-text">
                <span>{opt.label}</span>
                {opt.description && (
                  <span className="text-xs font-normal text-muted-foreground">
                    {opt.description}
                  </span>
                )}
              </span>
            </Button>
          );
        })}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (!multi) setSelected(new Set());
            setShowOther(!showOther);
          }}
          className={showOther ? 'border-primary bg-primary/10 text-primary' : ''}
        >
          {qt('userQuestion.other')}
        </Button>
        <Button
          size="sm"
          onClick={handleSubmit}
          onKeyDown={preventSpaceSubmit}
          disabled={!canSubmit}
          className="ml-auto"
        >
          {qt('userQuestion.submit')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onDismiss(q.questionId)}
          className="text-muted-foreground"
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
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              handleSubmit();
            }}
          />
        </div>
      )}
    </div>
  );
}

export function UserQuestionPanel({ questions, onAnswer, onDismiss }: UserQuestionPanelProps) {
  if (questions.length === 0) return null;

  return (
    <div className="mx-auto w-full max-w-[840px] space-y-2">
      {questions.map((q) => (
        <Alert key={q.questionId} className="gap-3 bg-card px-4 py-3">
          <div className="col-start-2 space-y-2">
            <p className="text-sm font-medium leading-snug">{q.question}</p>
            {q.options && q.options.length > 0 ? (
              <OptionsQuestion q={q} onAnswer={onAnswer} onDismiss={onDismiss} />
            ) : (
              <FreeTextQuestion q={q} onAnswer={onAnswer} onDismiss={onDismiss} />
            )}
          </div>
        </Alert>
      ))}
    </div>
  );
}
