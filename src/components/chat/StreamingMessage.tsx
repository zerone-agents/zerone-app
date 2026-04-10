'use client';

import { useState, useEffect, useRef, Fragment } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import {
  Message as AIMessage,
  MessageContent,
  MessageResponse,
} from '@/components/ai-elements/message';
import { Reasoning, ReasoningTrigger, ReasoningContent } from '@/components/ai-elements/reasoning';
import { Button } from '@/components/ui/button';
import { Shimmer } from '@/components/ai-elements/shimmer';
import { WidgetRenderer } from './WidgetRenderer';
import { ToolCallBlock } from './ToolCallBlock';
import { parseAllShowWidgets, computePartialWidgetKey } from './message-parsers';
import type { TranslationKey } from '@/i18n';
import type { StreamingBlock } from '@/types';

interface StreamingMessageProps {
  streamingBlocks: StreamingBlock[];
  isStreaming: boolean;
  sessionId?: string;
  streamingToolOutput?: string;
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

function ElapsedTimer() {
  const [elapsed, setElapsed] = useState(0);
  const startRef = useRef(0);

  useEffect(() => {
    startRef.current = Date.now();
    const interval = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startRef.current) / 1000));
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const mins = Math.floor(elapsed / 60);
  const secs = elapsed % 60;

  return (
    <span className="tabular-nums">
      {mins > 0 ? `${mins}m ${secs}s` : `${secs}s`}
    </span>
  );
}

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
  sessionId,
  streamingToolOutput,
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
                  <Reasoning key={block.id} isStreaming={block.isStreaming}>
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
                    toolId={block.toolId!}
                    input={JSON.parse(block.content)}
                    status={getToolStatus(block.toolId!)}
                    result={resultBlock?.content}
                  />
                );
              }
              case 'text':
                return <Fragment key={block.id}>{renderTextBlock(block, isStreaming, t)}</Fragment>;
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

function renderTextBlock(block: StreamingBlock, isStreaming: boolean, t: (key: TranslationKey) => string): React.ReactNode {
  const content = block.content;
  const blockKey = block.id;
  const hasWidgetFence = /```show-widget/.test(content);

  if (hasWidgetFence && isStreaming) {
    const lastFenceStart = content.lastIndexOf('```show-widget');
    const afterLastFence = content.slice(lastFenceStart);
    const lastFenceClosed = /```show-widget\s*\n?[\s\S]*?\n?\s*```/.test(afterLastFence);

    if (lastFenceClosed) {
      const allSegments = parseAllShowWidgets(content);
      return (
        <>
          {allSegments.map((seg, i) =>
            seg.type === 'text'
              ? <MessageResponse key={`${blockKey}-t-${i}`}>{seg.content}</MessageResponse>
              : <WidgetRenderer key={`${blockKey}-w-${i}`} widgetCode={seg.data.widget_code} isStreaming={false} title={seg.data.title} />
          )}
        </>
      );
    }

    const beforePart = content.slice(0, lastFenceStart).trim();
    const hasCompletedFences = beforePart && /```show-widget/.test(beforePart);
    const completedSegments = hasCompletedFences ? parseAllShowWidgets(beforePart) : [];

    const fenceBody = content.slice(lastFenceStart + '```show-widget'.length).trim();
    let partialCode: string | null = null;
    const keyIdx = fenceBody.indexOf('"widget_code"');
    if (keyIdx !== -1) {
      const colonIdx = fenceBody.indexOf(':', keyIdx + 13);
      if (colonIdx !== -1) {
        const quoteIdx = fenceBody.indexOf('"', colonIdx + 1);
        if (quoteIdx !== -1) {
          let raw = fenceBody.slice(quoteIdx + 1);
          raw = raw.replace(/"\s*\}\s*$/, '');
          if (raw.endsWith('\\')) raw = raw.slice(0, -1);
          try {
            partialCode = raw
              .replace(/\\\\/g, '\x00BACKSLASH\x00')
              .replace(/\\n/g, '\n')
              .replace(/\\t/g, '\t')
              .replace(/\\r/g, '\r')
              .replace(/\\"/g, '"')
              .replace(/\x00BACKSLASH\x00/g, '\\');
          } catch { partialCode = null; }
        }
      }
    }

    let scriptsTruncated = false;
    if (partialCode) {
      const lastScript = partialCode.lastIndexOf('<script');
      if (lastScript !== -1) {
        const afterScript = partialCode.slice(lastScript);
        if (!/<script[\s\S]*?<\/script>/i.test(afterScript)) {
          partialCode = partialCode.slice(0, lastScript).trim() || null;
          scriptsTruncated = true;
        }
      }
    }

    let partialTitle: string | undefined;
    const titleMatch = fenceBody.match(/"title"\s*:\s*"([^"]*?)"/);
    if (titleMatch) partialTitle = titleMatch[1];

    const partialWidgetKey = computePartialWidgetKey(content);

    return (
      <>
        {!hasCompletedFences && beforePart && (
          <MessageResponse key={`${blockKey}-pre`}>{beforePart}</MessageResponse>
        )}
        {completedSegments.map((seg, i) =>
          seg.type === 'text'
            ? <MessageResponse key={`${blockKey}-t-${i}`}>{seg.content}</MessageResponse>
            : <WidgetRenderer key={`${blockKey}-w-${i}`} widgetCode={seg.data.widget_code} isStreaming={false} title={seg.data.title} />
        )}
        {partialCode && partialCode.length > 10 ? (
          <WidgetRenderer key={`${blockKey}-${partialWidgetKey}`} widgetCode={partialCode} isStreaming={true} title={partialTitle} showOverlay={scriptsTruncated} />
        ) : (
          <Shimmer>{t('widget.loading')}</Shimmer>
        )}
      </>
    );
  }

  if (hasWidgetFence && !isStreaming) {
    const widgetSegments = parseAllShowWidgets(content);
    if (widgetSegments.length > 0) {
      return (
        <>
          {widgetSegments.map((seg, i) =>
            seg.type === 'text'
              ? <MessageResponse key={`${blockKey}-t-${i}`}>{seg.content}</MessageResponse>
              : <WidgetRenderer key={`${blockKey}-w-${i}`} widgetCode={seg.data.widget_code} isStreaming={false} title={seg.data.title} />
          )}
        </>
      );
    }
  }

  if (isStreaming) {
    const stripped = content
      .replace(/```show-widget[\s\S]*$/, '')
      .trim();
    if (stripped) return <MessageResponse key={`${blockKey}-pre`}>{stripped}</MessageResponse>;
    return null;
  }
  const stripped = content
    .replace(/```show-widget[\s\S]*?(```|$)/g, '')
    .trim();
  return stripped ? <MessageResponse key={blockKey}>{stripped}</MessageResponse> : null;
}
