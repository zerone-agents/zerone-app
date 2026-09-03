'use client';

import { ArrowsInLineVertical, CheckCircle, SpinnerGap, CaretRight } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Shimmer } from '@/components/ai-elements/shimmer';
import { useTranslation } from '@/hooks/useTranslation';
import type { StreamingBlock } from '@/types';
import { MessageResponse } from '@/components/ai-elements/message';
import { ControlledWorkDetailView, useWorkDetailTrigger } from './WorkDetailView';

interface CompactBlockProps {
  block: StreamingBlock;
}

export function CompactBlock({ block }: CompactBlockProps) {
  const { t } = useTranslation();
  const detail = useWorkDetailTrigger();
  const isStreaming = block.isStreaming ?? false;
  const isComplete = block.compactPhase === 'end';
  const summary = block.compactSummary;

  return (
    <div className="w-full">
      <Button
        variant="ghost"
        onClick={detail.open}
        className="flex w-full items-center gap-2 h-7 px-2 py-1 text-xs hover:bg-muted/30 rounded-sm transition-colors justify-start bg-primary/5"
      >
        <CaretRight
          size={12}
          className={cn(
            "shrink-0 text-muted-foreground/60 transition-transform duration-200",
            detail.isOpen && "rotate-90"
          )}
        />
        <ArrowsInLineVertical size={14} className="shrink-0 text-primary" />
        <span className="font-medium shrink-0 text-primary">
          {isStreaming
            ? <Shimmer>{t('compact.title')}</Shimmer>
            : t('compact.completed')}
        </span>
        {isComplete && summary && (
          <span className="font-mono text-muted-foreground/60 truncate flex-1">
            {summary.length > 80 ? summary.slice(0, 77) + '...' : summary}
          </span>
        )}
        {isStreaming ? (
          <SpinnerGap size={14} className="shrink-0 animate-spin text-primary/60" />
        ) : (
          <CheckCircle size={14} className="shrink-0 text-status-success-foreground" />
        )}
      </Button>

      <ControlledWorkDetailView
        detailId={detail.id}
        isStreaming={isStreaming}
        title={(
          <span className="flex min-w-0 items-center gap-2">
            <ArrowsInLineVertical size={14} className="shrink-0 text-primary" />
            <span className="shrink-0 font-medium text-primary">{isStreaming ? t('compact.title') : t('compact.completed')}</span>
            {summary && <span className="truncate font-mono text-muted-foreground/60">{summary}</span>}
          </span>
        )}
      >
              <div className="border-l-2 border-primary/30 pl-3 py-1">
                  {summary && (
                    <div className="text-xs text-muted-foreground mb-1">
                      {t('compact.summary')}
                    </div>
                  )}
                  {block.content && (
                    <MessageResponse className="mt-0 text-sm text-muted-foreground/80">
                      {block.content}
                    </MessageResponse>
                  )}
                  {!block.content && !summary && isStreaming && (
                    <div className="text-xs text-muted-foreground/50">
                      {t('compact.inProgress')}
                    </div>
                  )}
              </div>
      </ControlledWorkDetailView>
    </div>
  );
}
