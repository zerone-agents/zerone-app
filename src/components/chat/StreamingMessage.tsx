'use client';

import { Fragment, memo, useLayoutEffect, useMemo, useState } from 'react';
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
import { SpinnerGap, Warning } from '@/components/ui/icon';
import { CopyButton, FeedbackButtons, ForkButton } from './message-actions';
import { parsedToStreamingBlocks } from './message-parsers';
import { parseDBDate, cn } from '@/lib/utils';
import type { StreamingBlock } from '@/types';

interface StreamingMessageProps {
  content?: string;
  streamingBlocks?: StreamingBlock[];
  isStreaming: boolean;
  isWebSocketReconnecting?: boolean;
  completedAt?: string;
  messageId?: string;
  rowid?: number;
  sessionId?: string;
  feedback?: 'positive' | 'negative' | null;
  onFeedbackChange?: (feedback: 'positive' | 'negative' | null) => void;
  alwaysShowActions?: boolean;
  showActions?: boolean;
}

function StreamingMessageImpl({
  content,
  streamingBlocks: streamingBlocksProp,
  isStreaming,
  isWebSocketReconnecting,
  completedAt,
  messageId,
  rowid,
  sessionId,
  feedback,
  onFeedbackChange,
  alwaysShowActions,
  showActions = true,
}: StreamingMessageProps) {
  const { t } = useTranslation();
  const streamingBlocks = useMemo(
    () => streamingBlocksProp ?? parsedToStreamingBlocks(content ?? ''),
    [content, streamingBlocksProp],
  );
  // LobeUI needs the text present at this component's first streaming render as
  // its animation baseline. On a resumed session this is the accumulated text;
  // on a new response it is normally empty, so every incoming token animates.
  // The component can mount with an empty reconnecting snapshot. Capture each
  // text block when it first arrives instead of freezing an empty baseline;
  // LobeUI then renders the restored snapshot immediately and only animates
  // content appended afterwards.
  const [initialTextContentByBlock, setInitialTextContentByBlock] = useState(
    () => new Map<string, string>(),
  );
  useLayoutEffect(() => {
    if (!isStreaming) return;

    const next = new Map(initialTextContentByBlock);
    for (const block of streamingBlocks) {
      if (block.type === 'text' && !next.has(block.id)) {
        next.set(block.id, block.content.trim());
      }
    }
    // This must run before paint so a resumed snapshot cannot render one
    // intermediate animated frame before its baseline is captured.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (next.size !== initialTextContentByBlock.size) setInitialTextContentByBlock(next);
  }, [initialTextContentByBlock, isStreaming, streamingBlocks]);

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

  const isAwaitingModelResponse = isStreaming && !isWebSocketReconnecting && !streamingBlocks.some((block) => {
    if (block.isStreaming || block.isPending) return true;
    if (block.type !== 'tool_use') return false;
    return !streamingBlocks.some(
      (result) => result.type === 'tool_result' && result.toolId === block.toolId,
    );
  });

  const timestamp = useMemo(() => {
    if (!completedAt) return undefined;

    const sentAt = parseDBDate(completedAt);
    const now = new Date();
    const time = sentAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const isToday = sentAt.getFullYear() === now.getFullYear()
      && sentAt.getMonth() === now.getMonth()
      && sentAt.getDate() === now.getDate();

    return isToday
      ? time
      : `${String(sentAt.getMonth() + 1).padStart(2, '0')}/${String(sentAt.getDate()).padStart(2, '0')} ${time}`;
  }, [completedAt]);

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
                    metadata={resultBlock?.metadata}
                    subagentChildren={block.children}
                  />
                );
              }
              case 'text':
                return <Fragment key={block.id}>{renderTextBlock(
                  block,
                  isStreaming,
                  initialTextContentByBlock.get(block.id),
                )}</Fragment>;
              case 'compact':
                return <CompactBlock key={block.id} block={block} />;
              case 'warning':
                if (isSuppressedWarning(block.content)) {
                  return null;
                }
                return (
                  <div key={block.id} className="flex items-start gap-2 rounded-md border border-status-warning/30 bg-status-warning/10 px-3 py-2 text-sm text-status-warning-foreground">
                    <Warning size={16} className="shrink-0 mt-0.5" weight="fill" />
                    <span>{block.retryAttempt
                      ? t('streaming.reconnecting', { attempt: block.retryAttempt })
                      : block.content}</span>
                  </div>
                );
              default:
                return null;
            }
          })}
        {isStreaming && (isWebSocketReconnecting || isAwaitingModelResponse) && (
          <div className="flex items-center gap-2 py-1 text-sm text-muted-foreground">
            <SpinnerGap size={16} className="shrink-0 animate-spin" />
            <Shimmer>
              {t(isWebSocketReconnecting ? 'streaming.reconnecting' : 'streaming.waitingForModel')}
            </Shimmer>
          </div>
        )}
      </MessageContent>
      {!isStreaming && showActions && (
        <div className={cn(
          "flex items-center gap-1.5 transition-opacity duration-200",
          alwaysShowActions ? "opacity-100" : "opacity-0 group-hover:opacity-100"
        )}>
          {messageId && <CopyButton text={textForCopy} />}
          {sessionId && rowid && (
            <ForkButton sessionId={sessionId} rowid={rowid} />
          )}
          {messageId && onFeedbackChange && (
            <FeedbackButtons messageId={messageId} feedback={feedback ?? null} onChange={onFeedbackChange} />
          )}
          {timestamp && <span className="p-1.5 text-xs text-muted-foreground opacity-0 group-hover:opacity-100">{timestamp}</span>}
        </div>
      )}
    </AIMessage>
  );
}

export const StreamingMessage = memo(StreamingMessageImpl);

function renderTextBlock(
  block: StreamingBlock,
  isStreaming: boolean,
  initialTextContent?: string,
): React.ReactNode {
  const content = block.content;
  const blockKey = block.id;

  const stripped = content.trim();
  if (!stripped) return null;

  return (
    <MessageResponse
      key={blockKey}
      animated={isStreaming}
      streamAnimationInitialContent={initialTextContent}
    >
      {stripped}
    </MessageResponse>
  );
}

const SUPPRESSED_WARNINGS = new Set([
  'Provider does not support image input; images were stripped from the request',
]);

function isSuppressedWarning(raw: string): boolean {
  return SUPPRESSED_WARNINGS.has(raw);
}
