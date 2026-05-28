'use client';

import { Fragment } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import {
  Message as AIMessage,
  MessageContent,
  MessageResponse,
} from '@/components/ai-elements/message';
import { Reasoning, ReasoningTrigger, ReasoningContent } from '@/components/ai-elements/reasoning';
import { ToolCallBlock, PendingToolIndicator } from './ToolCallBlock';
import { CompactBlock } from './CompactBlock';
import { Shimmer } from '@/components/ai-elements/shimmer';
import { Warning } from '@/components/ui/icon';
import { CopyButton, FeedbackButtons } from './message-actions';
import { parseDBDate, cn } from '@/lib/utils';
import type { StreamingBlock } from '@/types';
import type { TranslationKey } from '@/i18n';

interface StreamingMessageProps {
  streamingBlocks: StreamingBlock[];
  isStreaming: boolean;
  completedAt?: string;
  messageId?: string;
  feedback?: 'positive' | 'negative' | null;
  onFeedbackChange?: (feedback: 'positive' | 'negative' | null) => void;
  alwaysShowActions?: boolean;
}

export function StreamingMessage({
  streamingBlocks,
  isStreaming,
  completedAt,
  messageId,
  feedback,
  onFeedbackChange,
  alwaysShowActions,
}: StreamingMessageProps) {
  const { t } = useTranslation();

  const getToolStatus = (toolId: string): 'running' | 'success' | 'error' | 'denied' => {
    const hasResult = streamingBlocks.some(
      b => b.toolId === toolId && b.type === 'tool_result'
    );
    if (!hasResult) return completedAt ? 'error' : 'running';
    const resultBlock = streamingBlocks.find(
      b => b.toolId === toolId && b.type === 'tool_result'
    );
    return resultBlock?.isError ? 'error' : 'success';
  };

  const textForCopy = streamingBlocks
    .filter(b => b.type === 'text')
    .map(b => b.content.trim())
    .join('\n');

  const timestamp = completedAt
    ? parseDBDate(completedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : undefined;

  return (
    <AIMessage from="assistant" className="group">
      <MessageContent>
        {streamingBlocks
          .filter(block => block.type !== 'tool_result')
          .map((block) => {
            switch (block.type) {
              case 'reasoning':
                return (
                  <Reasoning
                    key={block.id}
                    isStreaming={block.isStreaming}
                  >
                    <ReasoningTrigger />
                    <ReasoningContent>{block.content}</ReasoningContent>
                  </Reasoning>
                );
              case 'tool_use': {
                if (block.isPending) {
                  return <PendingToolIndicator key={block.id} toolName={block.toolName!} />;
                }
                const resultBlock = streamingBlocks.find(
                  b => b.type === 'tool_result' && b.toolId === block.toolId
                );
                return (
                  <ToolCallBlock
                    key={block.id}
                    toolName={block.toolName!}
                    input={JSON.parse(block.content)}
                    status={getToolStatus(block.toolId!)}
                    result={resultBlock?.content}
                    subagentChildren={block.children}
                    defaultExpanded={block.toolName === 'Agent' && (block.children?.length ?? 0) > 0}
                  />
                );
              }
              case 'text':
                return <Fragment key={block.id}>{renderTextBlock(block, isStreaming)}</Fragment>;
              case 'compact':
                return <CompactBlock key={block.id} block={block} />;
              case 'warning':
                return (
                  <div key={block.id} className="flex items-start gap-2 rounded-md border border-yellow-500/30 bg-yellow-500/10 px-3 py-2 text-sm text-yellow-600 dark:text-yellow-400">
                    <Warning size={16} className="shrink-0 mt-0.5" weight="fill" />
                    <span>{localizeWarning(block.content, t)}</span>
                  </div>
                );
              default:
                return null;
            }
          })}
        {isStreaming && streamingBlocks.length === 0 && (
          <Reasoning isStreaming={true}>
            <ReasoningTrigger getThinkingMessage={() => <Shimmer>{t('streaming.waiting')}</Shimmer>} />
          </Reasoning>
        )}
      </MessageContent>
      {!isStreaming && (
        <div className={cn(
          "flex items-center gap-1.5 transition-opacity duration-200",
          alwaysShowActions ? "opacity-100" : "opacity-0 group-hover:opacity-100"
        )}>
          {textForCopy && <CopyButton text={textForCopy} />}
          {messageId && onFeedbackChange && (
            <FeedbackButtons messageId={messageId} feedback={feedback ?? null} onChange={onFeedbackChange} />
          )}
          {timestamp && <span className="p-1.5 text-xs text-muted-foreground opacity-0 group-hover:opacity-100">{timestamp}</span>}
        </div>
      )}
    </AIMessage>
  );
}

function renderTextBlock(block: StreamingBlock, isStreaming: boolean): React.ReactNode {
  const content = block.content;
  const blockKey = block.id;

  if (isStreaming) {
    const stripped = content.trim();
    if (stripped) return <MessageResponse key={`${blockKey}-pre`}>{stripped}</MessageResponse>;
    return null;
  }
  const stripped = content.trim();
  return stripped ? <MessageResponse key={blockKey}>{stripped}</MessageResponse> : null;
}

const KNOWN_WARNINGS: Record<string, TranslationKey> = {
  'Provider does not support image input; images were stripped from the request': 'warning.imageNotSupported',
};

function localizeWarning(
  raw: string,
  t: (key: TranslationKey) => string,
): string {
  const key = KNOWN_WARNINGS[raw];
  return key ? t(key) : raw;
}
