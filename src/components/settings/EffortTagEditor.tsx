"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { X } from "@/components/ui/icon";
import { useTranslation } from "@/hooks/useTranslation";
import type { TranslationKey } from "@/i18n";

interface EffortTagEditorProps {
  efforts?: string[];
  onChange: (efforts: string[]) => void;
}

export function EffortTagEditor({ efforts = [], onChange }: EffortTagEditorProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const { t } = useTranslation();

  const addDraft = () => {
    const effort = draft.trim();
    if (effort && !efforts.includes(effort)) onChange([...efforts, effort]);
    setDraft('');
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && draft.trim()) addDraft();
    setOpen(nextOpen);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="h-8 w-36 justify-start px-3 text-xs font-normal"
        >
          <span className={efforts.length === 0 ? 'text-muted-foreground' : undefined}>
            {efforts.length === 0
              ? t('provider.effortNotApplicable' as TranslationKey)
              : t('provider.effortConfigured' as TranslationKey, { count: efforts.length })}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-2">
        <Input
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ',') {
              event.preventDefault();
              addDraft();
            } else if (event.key === 'Backspace' && !draft && efforts.length > 0) {
              onChange(efforts.slice(0, -1));
            }
          }}
          placeholder={t('provider.effortPlaceholder' as TranslationKey)}
          className="h-8 text-xs"
        />
        {efforts.length > 0 && (
          <div className="mt-2 flex min-h-8 flex-wrap content-start gap-1.5 rounded-md border bg-muted/20 p-2">
            {efforts.map((effort) => (
              <Badge key={effort} variant="secondary" className="rounded-md pr-1 font-normal">
                {effort}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-4 text-muted-foreground hover:text-foreground"
                  aria-label={t('provider.removeEffort' as TranslationKey, { effort })}
                  onClick={() => onChange(efforts.filter((value) => value !== effort))}
                >
                  <X size={12} />
                </Button>
              </Badge>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
