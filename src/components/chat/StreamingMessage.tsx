'use client';

import { useState, useEffect, useRef, Fragment, memo } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import {
  Message as AIMessage,
  MessageContent,
  MessageResponse,
} from '@/components/ai-elements/message';
import { Reasoning, ReasoningTrigger, ReasoningContent } from '@/components/ai-elements/reasoning';
import { Button } from '@/components/ui/button';
import { Shimmer } from '@/components/ai-elements/shimmer';
import { ToolCallBlock } from './ToolCallBlock';
import type { StreamingBlock } from '@/types';

interface StreamingMessageProps {
  streamingBlocks: StreamingBlock[];
  isStreaming: boolean;
  statusText?: string;
  onForceStop?: () => void;
}

/**
 * Thinking phase label that evolves over time to reduce perceived wait.
 * "思考中..." / "Thinking..."
 */
function ThinkingPhaseLabel() {
  const { t } = useTranslation();
  return <Shimmer>{t('streaming.thinking')}</Shimmer>;
}

const ElapsedTimer = memo(function ElapsedTimer() {
  const [elapsed, setElapsed] = useState(0);
  const startRef = useRef(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    startRef.current = Date.now();
    intervalRef.current = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startRef.current) / 1000));
    }, 1000);
    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, []);

  const mins = Math.floor(elapsed / 60);
  const secs = elapsed % 60;

  return (
    <span className="tabular-nums">
      {mins > 0 ? `${mins}m ${secs}s` : `${secs}s`}
    </span>
  );
});

function StreamingStatusBar({ statusText, onForceStop }: { statusText?: string; onForceStop?: () => void }) {
  const displayText = statusText || 'Thinking';

  // Parse elapsed seconds from statusText like "Running bash... (45s)"
  const elapsedMatch = statusText?.match(/\((\d+)s\)/);
  const toolElapsed = elapsedMatch ? parseInt(elapsedMatch[1], 10) : 0;
  const isWarning = toolElapsed >= 60;
  const isCritical = toolElapsed >= 90;

  return (
    <div className="flex items-center gap-3 py-2 px-1 text-xs text-muted-foreground">
      <div className="flex items-center gap-2">
        <span className={isCritical ? 'text-status-error-foreground' : isWarning ? 'text-status-warning-foreground' : undefined}>
          <Shimmer duration={1.5}>{displayText}</Shimmer>
        </span>
        {isWarning && !isCritical && (
          <span className="text-status-warning-foreground text-[10px]">Running longer than usual</span>
        )}
        {isCritical && (
          <span className="text-status-error-foreground text-[10px]">Tool may be stuck</span>
        )}
      </div>
      <span className="text-muted-foreground/50">|</span>
      <ElapsedTimer />
      {isCritical && onForceStop && (
        <Button
          variant="outline"
          size="xs"
          onClick={onForceStop}
          className="ml-auto border-status-error-border bg-status-error-muted text-[10px] font-medium text-status-error-foreground hover:bg-status-error-muted"
        >
          Force stop
        </Button>
      )}
    </div>
  );
}

export function StreamingMessage({
  streamingBlocks,
  isStreaming,
  statusText,
  onForceStop,
}: StreamingMessageProps) {
  const { t } = useTranslation();

  const getToolStatus = (toolId: string): 'running' | 'success' | 'error' | 'denied' => {
    const hasResult = streamingBlocks.some(
      b => b.toolId === toolId && b.type === 'tool_result'
    );
    if (!hasResult) return 'running';
    const resultBlock = streamingBlocks.find(
      b => b.toolId === toolId && b.type === 'tool_result'
    );
    return resultBlock?.isError ? 'error' : 'success';
  };

  const getRunningCommandSummary = (): string | undefined => {
    const runningTools = streamingBlocks.filter(
      b => b.type === 'tool_use' && !streamingBlocks.some(
        r => r.toolId === b.toolId && r.type === 'tool_result'
      )
    );
    if (runningTools.length === 0) {
      if (streamingBlocks.some(b => b.type === 'tool_use')) {
        return 'Generating response...';
      }
      return undefined;
    }
    const last = runningTools[runningTools.length - 1];
    const input = JSON.parse(last.content) as Record<string, unknown>;
    if (last.toolName === 'Bash' && input.command) {
      const cmd = String(input.command);
      return cmd.length > 80 ? cmd.slice(0, 80) + '...' : cmd;
    }
    if (input.file_path) return `${last.toolName}: ${String(input.file_path)}`;
    if (input.path) return `${last.toolName}: ${String(input.path)}`;
    return `Running ${last.toolName}...`;
  };

  return (
    <AIMessage from="assistant">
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
                    duration={block.durationMs ? Math.ceil(block.durationMs / 1000) : undefined}
                  >
                    <ReasoningTrigger />
                    <ReasoningContent>{block.content}</ReasoningContent>
                  </Reasoning>
                );
              case 'tool_use': {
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
                  />
                );
              }
              case 'text':
                return <Fragment key={block.id}>{renderTextBlock(block, isStreaming)}</Fragment>;
              default:
                return null;
            }
          })}

        {isStreaming && streamingBlocks.length === 0 && (
          <div className="py-2">
            <ThinkingPhaseLabel />
          </div>
        )}

        {isStreaming && <StreamingStatusBar statusText={
          statusText
          || getRunningCommandSummary()
          || (streamingBlocks.some(b => b.type === 'text') ? t('streaming.generating') : undefined)
        } onForceStop={onForceStop} />}
      </MessageContent>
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
