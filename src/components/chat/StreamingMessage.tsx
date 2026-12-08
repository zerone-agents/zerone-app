'use client';

import { Fragment, memo, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from '@/hooks/useTranslation';
import {
  Message as AIMessage,
  MessageContent,
  MessageResponse,
} from '@/components/ai-elements/message';
import { CompactBlock } from './CompactBlock';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/components/ai-elements/reasoning';
import { PendingToolIndicator, ToolCallBlock } from './ToolCallBlock';
import { Shimmer } from '@/components/ai-elements/shimmer';
import { CaretRight, SpinnerGap, Warning } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { CopyButton, FeedbackButtons, ForkButton } from './message-actions';
import { parsedToStreamingBlocks } from './message-parsers';
import { WorkProcessBlock } from './WorkProcessBlock';
import { MeasuredWindow } from './MeasuredWindow';
import { groupWorkProcessBlocks, type WorkProcessEntry } from './work-process';
import { completedOutputDuration, formatOutputDuration, getAssistantTextForCopy, resolveOutputTime, splitCompletedAssistantBlocks } from './assistant-output-status';
import { parseDBDate, cn } from '@/lib/utils';
import type { StreamingBlock } from '@/types';
import type { MessageIdentity } from '@/lib/session-store/types';

interface StreamingMessageProps {
  content?: string;
  streamingBlocks?: StreamingBlock[];
  isStreaming: boolean;
  isWebSocketReconnecting?: boolean;
  durationMs?: number;
  completedAt?: string;
  startedAt?: string | number;
  messageId?: string;
  sources?: MessageIdentity[];
  forkSource?: MessageIdentity | null;
  sessionId?: string;
  feedback?: 'positive' | 'negative' | null;
  onFeedbackChange?: (feedback: 'positive' | 'negative' | null) => void;
  alwaysShowActions?: boolean;
  showActions?: boolean;
  workProcessBlocksEnabled?: boolean;
  pinContent?: boolean;
}

function StreamingMessageImpl({
  content,
  streamingBlocks: streamingBlocksProp,
  isStreaming,
  isWebSocketReconnecting,
  completedAt,
  durationMs,
  startedAt,
  messageId,
  sources,
  forkSource,
  sessionId,
  feedback,
  onFeedbackChange,
  alwaysShowActions,
  showActions = true,
  workProcessBlocksEnabled = true,
  pinContent = false,
}: StreamingMessageProps) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  const [completedDetailsExpanded, setCompletedDetailsExpanded] = useState(false);
  const streamingBlocks = useMemo(
    () => streamingBlocksProp ?? parsedToStreamingBlocks(content ?? ''),
    [content, streamingBlocksProp],
  );
  const workProcessEntries = useMemo(
    () => groupWorkProcessBlocks(streamingBlocks),
    [streamingBlocks],
  );
  const completedBlocks = useMemo(
    () => splitCompletedAssistantBlocks(streamingBlocks),
    [streamingBlocks],
  );
  const completedDetailEntries = useMemo(
    () => groupWorkProcessBlocks(completedBlocks.details),
    [completedBlocks.details],
  );

  const textForCopy = getAssistantTextForCopy(streamingBlocks, workProcessBlocksEnabled);
  const resolvedForkSource = forkSource === undefined ? sources?.at(-1) : forkSource;

  const isAwaitingModelResponse = isStreaming && !isWebSocketReconnecting && !streamingBlocks.some((block) => {
    if (block.isStreaming || block.isPending) return true;
    if (block.type !== 'tool_use') return false;
    return !streamingBlocks.some(
      (result) => result.type === 'tool_result' && result.toolId === block.toolId,
    );
  });
  const startedAtMs = useMemo(() => resolveOutputTime(startedAt), [startedAt]);
  const outputDuration = !isStreaming ? completedOutputDuration(durationMs) : startedAtMs === undefined
    ? undefined
    : formatOutputDuration(now - startedAtMs);

  useEffect(() => {
    if (!isStreaming || startedAtMs === undefined) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isStreaming, startedAtMs]);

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

  const renderEntry = (entry: WorkProcessEntry, allowWorking: boolean, isLast: boolean) => {
    if (entry.kind === 'process') {
      const entryIsWorking = allowWorking && isLast;
      return (
        <WorkProcessBlock
          key={entry.id}
          windowKey={`${sessionId}:${messageId ?? startedAt}:${entry.id}`}
          pinContent={pinContent}
          blocks={entry.blocks}
          isWorking={entryIsWorking}
          isAwaitingModelResponse={entryIsWorking && isAwaitingModelResponse}
        />
      );
    }
    const block = entry.block;
    switch (block.type) {
      case 'reasoning':
        return <Reasoning isStreaming={block.isStreaming}>
          <ReasoningTrigger />
          <ReasoningContent>{block.content}</ReasoningContent>
        </Reasoning>;
      case 'text':
        return <Fragment key={block.id}>{renderTextBlock(block, allowWorking)}</Fragment>;
      case 'compact':
        return <CompactBlock key={block.id} block={block} />;
      case 'tool_use': {
        if (block.isPending) return <PendingToolIndicator key={block.id} toolName={block.toolName!} />;
        const result = streamingBlocks.find(
          (candidate) => candidate.type === 'tool_result' && candidate.toolId === block.toolId,
        );
        return (
          <ToolCallBlock
            key={block.id}
            toolName={block.toolName!}
            input={JSON.parse(block.content)}
            status={!result ? (isStreaming ? 'running' : 'error') : result.isError ? 'error' : 'success'}
            result={result?.content}
            metadata={result?.metadata}
            subagentChildren={block.children}
          />
        );
      }
      case 'warning':
        if (isSuppressedWarning(block.content)) return null;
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
  };

  const renderEntries = (entries: WorkProcessEntry[], allowWorking: boolean) => entries.map((entry, index) => {
    const id = entry.kind === 'process' ? entry.id : entry.block.id;
    return <MeasuredWindow key={id} id={!messageId ? `active-stream-entry-${id}` : undefined}
      cacheKey={`${sessionId}:${messageId ?? startedAt}:${id}`} pinned={pinContent || allowWorking}>
      {() => renderEntry(entry, allowWorking, index === entries.length - 1)}
    </MeasuredWindow>;
  });

  const renderOriginalBlocks = () => renderEntries(streamingBlocks
    .filter(block => block.type !== 'tool_result')
    .map(block => ({ kind: 'block' as const, block })), isStreaming);

  return (
    <AIMessage from="assistant" className="group">
      <MessageContent>
        {workProcessBlocksEnabled && (!isStreaming || outputDuration) && (
          <div className="mb-1 border-b border-border/60 pb-2 text-sm text-muted-foreground">
            {isStreaming ? (
              outputDuration !== undefined && <span>{t('assistantOutput.workingFor', { duration: outputDuration })}</span>
            ) : (
              <Button
                variant="ghost"
                size={null}
                className="group/worked-trigger h-auto gap-1.5 p-0 text-muted-foreground transition-colors hover:bg-transparent hover:text-foreground"
                onClick={() => setCompletedDetailsExpanded((expanded) => !expanded)}
                disabled={completedBlocks.details.length === 0}
              >
                <span>{outputDuration === undefined
                  ? t('assistantOutput.completed')
                  : t('assistantOutput.workedFor', { duration: outputDuration })}</span>
                {completedBlocks.details.length > 0 && (
                  <CaretRight className={cn('size-4 opacity-0 transition-[transform,opacity] group-hover/worked-trigger:opacity-100', completedDetailsExpanded && 'rotate-90')} />
                )}
              </Button>
            )}
          </div>
        )}
        {!workProcessBlocksEnabled && renderOriginalBlocks()}
        {workProcessBlocksEnabled && isStreaming && renderEntries(workProcessEntries, true)}
        <AnimatePresence initial={false}>
          {workProcessBlocksEnabled && !isStreaming && completedDetailsExpanded && completedBlocks.details.length > 0 && (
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
                {renderEntries(completedDetailEntries, false)}
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
        {workProcessBlocksEnabled && !isStreaming && completedBlocks.finalText && renderTextBlock(completedBlocks.finalText, false)}
        {isStreaming && (isWebSocketReconnecting || (isAwaitingModelResponse && workProcessEntries.at(-1)?.kind !== 'process')) && (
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
          {sessionId && resolvedForkSource && (
            <ForkButton sessionId={sessionId} source={resolvedForkSource} />
          )}
          {messageId && onFeedbackChange && (
            sessionId && sources?.length ? <FeedbackButtons sessionId={sessionId} sources={sources} feedback={feedback ?? null} onChange={onFeedbackChange} /> : null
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
): React.ReactNode {
  const content = block.content;
  const blockKey = block.id;

  const stripped = content.trim();
  if (!stripped) return null;

  return (
    <MessageResponse
      key={blockKey}
      animated={isStreaming}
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
