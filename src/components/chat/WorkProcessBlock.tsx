'use client';

import { useMemo } from 'react';
import { CaretRight, Globe, Lightning, ListMagnifyingGlass, PenNib, SpinnerGap, TerminalWindow, Wrench } from '@/components/ui/icon';
import { Collapsible, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/components/ai-elements/reasoning';
import { Shimmer } from '@/components/ai-elements/shimmer';
import { PendingToolIndicator, ToolCallBlock } from './ToolCallBlock';
import {
  getWorkProcessIconKind,
  getWorkProcessSummaries,
  formatLiveWorkStatus,
  hasWorkProcessToolCalls,
} from './work-process';
import type { StreamingBlock } from '@/types';
import { ControlledWorkDetailView, useWorkDetailTrigger } from './WorkDetailView';

interface WorkProcessBlockProps {
  blocks: StreamingBlock[];
  isWorking: boolean;
  isAwaitingModelResponse: boolean;
}

export function WorkProcessBlock({ blocks, isWorking, isAwaitingModelResponse }: WorkProcessBlockProps) {
  const { t } = useTranslation();
  const detail = useWorkDetailTrigger();
  const unresolvedTools = blocks.filter((block) =>
    block.type === 'tool_use'
    && !blocks.some((result) => result.type === 'tool_result' && result.toolId === block.toolId),
  );
  const currentTool = unresolvedTools[unresolvedTools.length - 1];
  const activeReasoning = [...blocks].reverse().find((block) => block.type === 'reasoning' && block.isStreaming);
  const currentToolLabel = currentTool?.toolName
    ? (unresolvedTools.length > 1
      ? t('workProcess.multipleTools', { tool: currentTool.toolName, count: unresolvedTools.length - 1 })
      : currentTool.toolName)
    : null;
  const toolStatus = currentToolLabel
    ? t('workProcess.callingTool', { tool: currentToolLabel })
    : null;
  const statusText = toolStatus
    ?? (activeReasoning ? t('workProcess.thinking') : null)
    ?? (isAwaitingModelResponse ? t('streaming.waitingForModel') : null);
  const status = statusText ? formatLiveWorkStatus(statusText) : null;
  const completedSummary = getWorkProcessSummaries(blocks)
    .map((summary) => t(`workProcess.${summary}` as Parameters<typeof t>[0]))
    .join(', ');
  const iconKind = getWorkProcessIconKind(blocks);
  const CompletedIcon = iconKind === 'edit'
    ? PenNib
    : iconKind === 'command'
      ? TerminalWindow
      : iconKind === 'read'
        ? ListMagnifyingGlass
        : iconKind === 'skill'
          ? Lightning
          : iconKind === 'web'
            ? Globe
            : Wrench;

  const getToolStatus = (toolId: string): 'running' | 'success' | 'error' | 'denied' => {
    const result = blocks.find((block) => block.type === 'tool_result' && block.toolId === toolId);
    if (!result) return isWorking ? 'running' : 'error';
    return result.isError ? 'error' : 'success';
  };

  const visibleBlocks = useMemo(() => blocks.filter((block) => block.type !== 'tool_result'), [blocks]);

  if (!isWorking && !hasWorkProcessToolCalls(blocks)) {
    return visibleBlocks.map((block) => block.type === 'reasoning' ? (
      <Reasoning key={block.id} isStreaming={false}>
        <ReasoningTrigger />
        <ReasoningContent>{block.content}</ReasoningContent>
      </Reasoning>
    ) : null);
  }

  return (
    <Collapsible className="not-prose" open={detail.isOpen} onOpenChange={(open) => open ? detail.open() : detail.close()}>
      <CollapsibleTrigger
        className="group/process-trigger inline-flex cursor-pointer items-center gap-2 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        {isWorking ? <SpinnerGap className="size-4 shrink-0 animate-spin" /> : <CompletedIcon className="size-4 shrink-0" />}
        {isWorking && status
          ? <Shimmer className="min-w-0 truncate">{status}</Shimmer>
          : <span className="min-w-0 truncate">{completedSummary}</span>}
        <CaretRight className={cn('size-4 shrink-0 opacity-0 transition-[transform,opacity] group-hover/process-trigger:opacity-100', detail.isOpen && 'rotate-90')} />
      </CollapsibleTrigger>

      <ControlledWorkDetailView
        detailId={detail.id}
        isStreaming={isWorking}
        title={(
          <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
            {isWorking ? <SpinnerGap className="size-4 shrink-0 animate-spin" /> : <CompletedIcon className="size-4 shrink-0" />}
            <span className="truncate">{isWorking && status ? status : completedSummary}</span>
          </span>
        )}
        contentClassName="text-sm text-muted-foreground outline-none"
        showContentGuide={false}
      >
              {visibleBlocks.map((block) => {
                if (block.type === 'reasoning') {
                  return (
                    <Reasoning key={block.id} isStreaming={block.isStreaming}>
                      <ReasoningTrigger />
                      <ReasoningContent>{block.content}</ReasoningContent>
                    </Reasoning>
                  );
                }
                if (block.type === 'tool_use') {
                  if (block.isPending) return <PendingToolIndicator key={block.id} toolName={block.toolName!} rowTone="foreground" />;
                  const result = blocks.find((candidate) => candidate.type === 'tool_result' && candidate.toolId === block.toolId);
                  return (
                    <ToolCallBlock
                      key={block.id}
                      toolName={block.toolName!}
                      input={JSON.parse(block.content)}
                      status={getToolStatus(block.toolId!)}
                      result={result?.content}
                      metadata={result?.metadata}
                      subagentChildren={block.children}
                      rowTone="foreground"
                    />
                  );
                }
                return null;
              })}
      </ControlledWorkDetailView>
    </Collapsible>
  );
}
