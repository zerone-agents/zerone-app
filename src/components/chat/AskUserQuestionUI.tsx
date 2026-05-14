'use client';

import { useState, useMemo } from 'react';
import {
  Confirmation,
  ConfirmationTitle,
  ConfirmationRequest,
  ConfirmationActions,
  ConfirmationAction,
} from '@/components/ai-elements/confirmation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { translate, type Locale, type TranslationKey } from '@/i18n';

const CJK_RANGE = /[\u4e00-\u9fff\u3400-\u4dbf\u3000-\u303f\uff00-\uffef]/;

function detectLocale(text: string): Locale {
  const cjk = (text.match(CJK_RANGE) || []).length;
  return cjk > 0 ? 'zh' : 'en';
}

export function AskUserQuestionUI({
  toolInput,
  onSubmit,
  onDismiss,
}: {
  toolInput: Record<string, unknown>;
  onSubmit: (decision: 'allow', updatedInput: Record<string, unknown>) => void;
  onDismiss: () => void;
}) {
  const questions = useMemo(() => ((toolInput.questions || []) as Array<Record<string, unknown>>).map((q) => ({
    question: String(q.question || ''),
    options: Array.isArray(q.options) ? (q.options as Array<unknown>).map((opt) =>
      typeof opt === 'string' ? { label: opt } : opt as { label: string; description?: string }
    ) : [],
    multiSelect: !!q.allow_multiselect || !!q.multiSelect,
    header: q.header ? String(q.header) : undefined,
  })), [toolInput.questions]);

  const qt = useMemo(() => {
    const allText = questions.map(q => q.question).join(' ');
    const locale = detectLocale(allText);
    return (key: TranslationKey) => translate(locale, key);
  }, [questions]);
  const [selections, setSelections] = useState<Record<string, Set<string>>>({});
  const [otherTexts, setOtherTexts] = useState<Record<string, string>>({});
  const [useOther, setUseOther] = useState<Record<string, boolean>>({});

  const toggleOption = (qIdx: string, label: string, multi: boolean) => {
    setSelections((prev) => {
      const current = new Set(prev[qIdx] || []);
      if (multi) {
        if (current.has(label)) { current.delete(label); } else { current.add(label); }
      } else {
        current.clear();
        current.add(label);
      }
      return { ...prev, [qIdx]: current };
    });
    setUseOther((prev) => ({ ...prev, [qIdx]: false }));
  };

  const toggleOther = (qIdx: string, multi: boolean) => {
    if (!multi) {
      setSelections((prev) => ({ ...prev, [qIdx]: new Set() }));
    }
    setUseOther((prev) => ({ ...prev, [qIdx]: !prev[qIdx] }));
  };

  const handleSubmit = () => {
    const answers: Record<string, string> = {};
    questions.forEach((q, i) => {
      const qIdx = String(i);
      const selected = Array.from(selections[qIdx] || []);
      if (useOther[qIdx] && otherTexts[qIdx]?.trim()) {
        selected.push(otherTexts[qIdx].trim());
      }
      answers[q.question] = selected.join(', ');
    });
    onSubmit('allow', { questions: toolInput.questions, answers });
  };

  const hasAnswer = questions.some((_, i) => {
    const qIdx = String(i);
    return (selections[qIdx]?.size || 0) > 0 || (useOther[qIdx] && otherTexts[qIdx]?.trim());
  });

  return (
    <Confirmation
      approval={{ id: 'ask-user' }}
      state="approval-requested"
      className="gap-3"
    >
      <ConfirmationTitle>
        <span className="font-medium">AskUserQuestion</span>
      </ConfirmationTitle>

      <div className="space-y-4 col-start-2">
        {questions.map((q, i) => {
          const qIdx = String(i);
          const selected = selections[qIdx] || new Set<string>();
          return (
            <div key={qIdx} className="space-y-2">
              {q.header && (
                <span className="inline-block rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {q.header}
                </span>
              )}
              <p className="text-sm font-medium">{q.question}</p>
              <div className="flex flex-wrap gap-2">
                {q.options.map((opt) => {
                  const isSelected = selected.has(opt.label);
                  return (
                    <Button
                      key={opt.label}
                      variant="outline"
                      size="sm"
                      onClick={() => toggleOption(qIdx, opt.label, q.multiSelect)}
                      className={isSelected
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border bg-background text-foreground hover:bg-muted'
                      }
                      title={opt.description}
                    >
                      {q.multiSelect && (
                        <span className="mr-1.5">{isSelected ? '☑' : '☐'}</span>
                      )}
                      {opt.label}
                    </Button>
                  );
                })}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => toggleOther(qIdx, q.multiSelect)}
                  className={useOther[qIdx]
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border bg-background text-foreground hover:bg-muted'
                  }
                >
                  {qt('userQuestion.other')}
                </Button>
              </div>
              {useOther[qIdx] && (
                <Input
                  type="text"
                  placeholder={qt('userQuestion.placeholder')}
                  value={otherTexts[qIdx] || ''}
                  onChange={(e) => setOtherTexts((prev) => ({ ...prev, [qIdx]: e.target.value }))}
                  className="text-xs"
                  autoFocus
                />
              )}
            </div>
          );
        })}
      </div>

      <ConfirmationRequest>
        <ConfirmationActions>
          <ConfirmationAction
            variant="outline"
            onClick={onDismiss}
          >
            {qt('userQuestion.exit')}
          </ConfirmationAction>
          <ConfirmationAction
            variant="default"
            onClick={handleSubmit}
            disabled={!hasAnswer}
          >
            {qt('userQuestion.submit')}
          </ConfirmationAction>
        </ConfirmationActions>
      </ConfirmationRequest>
    </Confirmation>
  );
}
