'use client';

import { Fragment } from 'react';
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
import { CompactBlock } from './CompactBlock';
import { Warning } from '@/components/ui/icon';
import { CopyButton } from './message-actions';
import { parseDBDate } from '@/lib/utils';
import type { StreamingBlock } from '@/types';
import type { TranslationKey } from '@/i18n';

interface StreamingMessageProps {
  streamingBlocks: StreamingBlock[];
  isStreaming: boolean;
  statusText?: string;
  onForceStop?: () => void;
  completedAt?: string;
}

/**
 * Thinking phase label that evolves over time to reduce perceived wait.
 * "思考中..." / "Thinking..."
 */
function ThinkingPhaseLabel() {
  const { t } = useTranslation();
  return <Shimmer>{t('streaming.thinking')}</Shimmer>;
}

function StreamingStatusBar({ statusText, onForceStop }: { statusText?: string; onForceStop?: () => void }) {
  const { t } = useTranslation();
  const displayText = statusText || t('streaming.thinking').replace('...', '');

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
          <span className="text-status-warning-foreground text-[10px]">{t('streaming.runningLonger')}</span>
        )}
        {isCritical && (
          <span className="text-status-error-foreground text-[10px]">{t('streaming.toolMayBeStuck')}</span>
        )}
      </div>
      {isCritical && onForceStop && (
        <Button
          variant="outline"
          size="xs"
          onClick={onForceStop}
          className="ml-auto border-status-error-border bg-status-error-muted text-[10px] font-medium text-status-error-foreground hover:bg-status-error-muted"
        >
          {t('streaming.forceStop')}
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
  completedAt,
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
        return t('streaming.generatingResponse');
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
    return t('streaming.runningTool', { tool: last.toolName ?? 'tool' });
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
      {!isStreaming && (
        <div className="flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
          {timestamp && <span className="text-xs text-muted-foreground/50">{timestamp}</span>}
          {textForCopy && <CopyButton text={textForCopy} />}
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
