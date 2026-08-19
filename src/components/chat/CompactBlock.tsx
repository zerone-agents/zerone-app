'use client';

import { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ArrowsInLineVertical, CheckCircle, SpinnerGap, CaretRight } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Shimmer } from '@/components/ai-elements/shimmer';
import { useTranslation } from '@/hooks/useTranslation';
import type { StreamingBlock } from '@/types';
import { CollapsibleStreamBody } from '@/components/ai-elements/collapsible-stream-body';
import { MessageResponse } from '@/components/ai-elements/message';

interface CompactBlockProps {
  block: StreamingBlock;
}

export function CompactBlock({ block }: CompactBlockProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const isStreaming = block.isStreaming ?? false;
  const isComplete = block.compactPhase === 'end';
  const summary = block.compactSummary;

  return (
    <div className="w-full">
      <Button
        variant="ghost"
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-2 h-7 px-2 py-1 text-xs hover:bg-muted/30 rounded-sm transition-colors justify-start bg-primary/5"
      >
        <CaretRight
          size={12}
          className={cn(
            "shrink-0 text-muted-foreground/60 transition-transform duration-200",
            expanded && "rotate-90"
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

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0 }}
            animate={{ height: 'auto' }}
            exit={{ height: 0 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            style={{ overflow: 'hidden', transformOrigin: 'top' }}
          >
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.12, ease: 'easeOut' }}
            >
              <div className="ml-1.5 mt-0.5 border-l-2 border-primary/30 pl-2 py-1">
                <CollapsibleStreamBody
                  isStreaming={isStreaming}
                  onCollapse={() => setExpanded(false)}
                >
                  {summary && (
                    <div className="text-xs text-muted-foreground mb-1">
                      {t('compact.summary')}
                    </div>
                  )}
                  {block.content && (
                    <MessageResponse
                      animated={isStreaming}
                      className="mt-0 text-sm text-muted-foreground/80"
                    >
                      {block.content}
                    </MessageResponse>
                  )}
                  {!block.content && !summary && isStreaming && (
                    <div className="text-xs text-muted-foreground/50">
                      {t('compact.inProgress')}
                    </div>
                  )}
                </CollapsibleStreamBody>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
