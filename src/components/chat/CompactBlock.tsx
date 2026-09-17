'use client';

import { ArrowsInLineVertical, CheckCircle, SpinnerGap, CaretRight, XCircle } from '@/components/ui/icon';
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

const truncate = (value: string) => (value.length > 80 ? `${value.slice(0, 77)}...` : value);

export function CompactBlock({ block }: CompactBlockProps) {
  const { t } = useTranslation();
  const detail = useWorkDetailTrigger();
  const isStreaming = block.isStreaming ?? false;
  const isComplete = block.compactPhase === 'end';
  const isFailed = block.compactPhase === 'failed';
  const isNoop = isComplete && block.compacted === false;
  const summary = block.compactSummary;
  const errorText = block.compactError;
  const tone = isFailed
    ? 'text-status-error-foreground'
    : isNoop
      ? 'text-muted-foreground'
      : 'text-primary';
  const label = isStreaming
    ? t('compact.title')
    : isFailed
      ? t('compact.failed')
      : isNoop
        ? t('compact.noHistory')
        : t('compact.completed');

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
        <ArrowsInLineVertical
          size={14}
          className={cn('shrink-0', tone)}
        />
        <span className={cn('font-medium shrink-0', tone)}>
          {isStreaming ? <Shimmer>{t('compact.title')}</Shimmer> : label}
        </span>
        {isComplete && summary && (
          <span className="font-mono text-muted-foreground/60 truncate flex-1">
            {truncate(summary)}
          </span>
        )}
        {isFailed && errorText && (
          <span className="font-mono text-status-error-foreground/60 truncate flex-1">
            {truncate(errorText)}
          </span>
        )}
        {isStreaming ? (
          <SpinnerGap size={14} className="shrink-0 animate-spin text-primary/60" />
        ) : isFailed ? (
          <XCircle size={14} className="shrink-0 text-status-error-foreground" />
        ) : (
          <CheckCircle size={14} className={cn('shrink-0', isNoop ? 'text-muted-foreground' : 'text-status-success-foreground')} />
        )}
      </Button>

      <ControlledWorkDetailView
        detailId={detail.id}
        isStreaming={isStreaming}
        title={(
          <span className="flex min-w-0 items-center gap-2">
            <ArrowsInLineVertical
              size={14}
              className={cn('shrink-0', tone)}
            />
            <span className={cn('shrink-0 font-medium', tone)}>
              {label}
            </span>
            {summary && <span className="truncate text-muted-foreground/60">{summary}</span>}
          </span>
        )}
      >
              <div>
                  {isFailed && errorText && (
                    <div className="mb-2">
                      <div className="text-xs text-muted-foreground mb-1">
                        {t('compact.errorDetails')}
                      </div>
                      <div className="rounded-sm bg-status-error-muted px-2 py-1 text-xs text-status-error-foreground whitespace-pre-wrap break-words">
                        {errorText}
                      </div>
                    </div>
                  )}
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
