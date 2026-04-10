'use client';

import { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { CaretRight, CheckCircle, XCircle } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { CodeBlock } from '@/components/ai-elements/code-block';

interface ToolResultBlockProps {
  content: string;
  isError?: boolean;
}

function truncateContent(content: string, maxLen: number = 100): string {
  if (content.length <= maxLen) return content;
  return content.slice(0, maxLen) + '...';
}

export function ToolResultBlock({ content, isError }: ToolResultBlockProps) {
  const [expanded, setExpanded] = useState(false);

  const statusIcon = isError
    ? <XCircle size={14} className="shrink-0 text-red-500" />
    : <CheckCircle size={14} className="shrink-0 text-green-500" />;

  const truncated = truncateContent(content);

  return (
    <div className="w-full">
      <Button
        variant="ghost"
        onClick={() => setExpanded(!expanded)}
        className={cn(
          "flex w-full items-center gap-2 px-2 py-1 h-auto text-xs justify-start rounded-sm",
          isError && "bg-destructive/5"
        )}
      >
        <CaretRight
          size={12}
          className={cn(
            "shrink-0 text-muted-foreground/60 transition-transform duration-200",
            expanded && "rotate-90"
          )}
        />
        <span className="font-mono text-muted-foreground/60 truncate flex-1">
          {truncated}
        </span>
        {statusIcon}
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
              <div className={cn(
                "ml-1.5 mt-0.5 border-l-2 pl-2 py-1",
                isError ? "border-destructive/50" : "border-border/50"
              )}>
                <CodeBlock
                  code={content.length > 5000 ? content.slice(0, 5000) + '\n...(truncated)' : content}
                  language="json"
                />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}