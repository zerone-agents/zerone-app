'use client';

import { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { CaretRight, SpinnerGap, CheckCircle, XCircle, Warning, Stop } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { MarkdownContent } from '@/components/ui/markdown-content';
import { Reasoning, ReasoningTrigger, ReasoningContent } from '@/components/ai-elements/reasoning';
import { MessageResponse } from '@/components/ai-elements/message';
import { useTranslation } from '@/hooks/useTranslation';
import { CollapseFooter } from '@/components/ai-elements/collapse-footer';
import type { StreamingBlock } from '@/types';
import { PendingToolIndicator, ToolCallBlock } from './ToolCallBlock';

// ── MultiTask 最终结果解析 ──
// 与 SDK multi-task.ts 的 SubtaskResult 对齐（含 aborted 状态）
interface MultiTaskSubtaskResult {
  status: 'completed' | 'failed' | 'aborted';
  index: number;
  description: string;
  output: string | null;
  error: string | null;
  toolsUsed: string[];
  sessionId: string;
  maxTurnsHit: boolean;
}

interface MultiTaskPayload {
  summary?: string;
  results: MultiTaskSubtaskResult[];
}

// 子任务在 UI 上的状态（aborted 来自 SDK，running 是流式中暂态）
type TaskGroupStatus = 'completed' | 'failed' | 'aborted' | 'running';

export function parseMultiTaskResult(result: string | undefined): MultiTaskPayload | null {
  if (!result) return null;
  try {
    const parsed = JSON.parse(result);
    if (parsed && Array.isArray(parsed.results)) {
      return parsed as MultiTaskPayload;
    }
    return null;
  } catch {
    return null;
  }
}

// ── 子任务分组 ──
interface TaskGroup {
  taskIndex: number | undefined;
  description: string | undefined;
  blocks: StreamingBlock[];
}

function groupChildrenByTask(blocks: StreamingBlock[] | undefined): TaskGroup[] {
  if (!blocks || blocks.length === 0) return [];
  const map = new Map<string, TaskGroup>();
  for (const block of blocks) {
    const key = block.taskIndex === undefined ? '__default__' : String(block.taskIndex);
    let group = map.get(key);
    if (!group) {
      group = { taskIndex: block.taskIndex, description: block.taskDescription, blocks: [] };
      map.set(key, group);
    }
    // 优先保留最早出现的 description（避免流式过程中切换）
    if (!group.description && block.taskDescription) {
      group.description = block.taskDescription;
    }
    group.blocks.push(block);
  }
  // 按 taskIndex 升序排序（undefined 排在最前）
  return Array.from(map.values()).sort((a, b) => {
    if (a.taskIndex === undefined && b.taskIndex === undefined) return 0;
    if (a.taskIndex === undefined) return -1;
    if (b.taskIndex === undefined) return 1;
    return a.taskIndex - b.taskIndex;
  });
}

type ChildToolStatus = 'running' | 'success' | 'error' | 'denied';

function getChildToolStatus(blocks: StreamingBlock[], childToolId: string, parentStatus: ChildToolStatus): ChildToolStatus {
  const hasResult = blocks.some(b => b.toolId === childToolId && b.type === 'tool_result');
  if (!hasResult) return parentStatus === 'error' ? 'error' : 'running';
  const resultBlock = blocks.find(b => b.toolId === childToolId && b.type === 'tool_result');
  return resultBlock?.isError ? 'error' : 'success';
}

function getGroupRuntimeStatus(group: TaskGroup): 'running' | 'completed' {
  return group.blocks.some(b => b.isStreaming) ? 'running' : 'completed';
}

function getGroupFinalStatus(group: TaskGroup, payload: MultiTaskPayload | null, isParentRunning: boolean): TaskGroupStatus {
  // 优先级 1：marker block（SDK 的 subtask_completed 事件触发的明确完成信号）
  // 这是最权威的来源，避免被流式过程中的「中间空窗期」误判
  const marker = group.blocks.find(b => b.isDoneMarker);
  if (marker) {
    if (marker.subtaskStatus === 'aborted') return 'aborted';
    return marker.isError ? 'failed' : 'completed';
  }
  // 优先级 2：父 MultiTask 仍在运行时，无 doneMarker 的子 task 必然还在跑
  // （即使当前没有 streaming block，也只是工具调用之间的空窗期，不应判完成）
  if (isParentRunning || getGroupRuntimeStatus(group) === 'running') return 'running';
  // 优先级 3：父 MultiTask 工具完成后的聚合 payload（含 aborted）
  if (payload) {
    const matched = payload.results.find(r => r.index === group.taskIndex);
    if (matched) {
      if (matched.status === 'aborted') return 'aborted';
      return matched.status === 'failed' ? 'failed' : 'completed';
    }
  }
  return 'completed';
}

function GroupStatusIcon({ status }: { status: TaskGroupStatus }) {
  if (status === 'running') return <SpinnerGap size={12} className="shrink-0 animate-spin text-muted-foreground" />;
  if (status === 'failed') return <XCircle size={12} className="shrink-0 text-status-error-foreground" />;
  if (status === 'aborted') return <Stop size={11} className="shrink-0 text-status-warning-foreground" />;
  return <CheckCircle size={12} className="shrink-0 text-status-success-foreground" />;
}

function renderGroupBlocks(
  blocks: StreamingBlock[],
  parentStatus: ChildToolStatus,
): React.ReactNode {
  return blocks.filter(b => b.type !== 'tool_result').map((block) => {
    switch (block.type) {
      case 'reasoning':
        return (
          <Reasoning key={block.id} isStreaming={block.isStreaming}>
            <ReasoningTrigger />
            <ReasoningContent>{block.content}</ReasoningContent>
          </Reasoning>
        );
      case 'tool_use': {
        if (block.isPending) {
          return <PendingToolIndicator key={block.id} toolName={block.toolName!} />;
        }
        const childResult = blocks.find(
          b => b.type === 'tool_result' && b.toolId === block.toolId
        );
        return (
          <ToolCallBlock
            key={block.id}
            toolName={block.toolName!}
            input={JSON.parse(block.content)}
            status={getChildToolStatus(blocks, block.toolId!, parentStatus)}
            result={childResult?.content}
            metadata={childResult?.metadata}
          />
        );
      }
      case 'text':
        return (
          <div key={block.id} className="text-sm">
            <MessageResponse>{block.content.trim()}</MessageResponse>
          </div>
        );
      default:
        return null;
    }
  });
}

interface MultiTaskChildrenViewProps {
  subagentChildren: StreamingBlock[];
  parentStatus: ChildToolStatus;
  /** MultiTask 完成后的最终结果（JSON 字符串） */
  finalResult?: string;
  /** 父 block 是否还在运行中 */
  isParentRunning: boolean;
  /** 父 block 的展开状态控制 */
  onCollapseParent: () => void;
}

export function MultiTaskChildrenView({
  subagentChildren,
  parentStatus,
  finalResult,
  isParentRunning,
  onCollapseParent,
}: MultiTaskChildrenViewProps) {
  const { t } = useTranslation();
  const [expandedTaskKeys, setExpandedTaskKeys] = useState<Set<string>>(new Set());
  const groups = groupChildrenByTask(subagentChildren);
  const payload = parseMultiTaskResult(finalResult);

  const setTaskExpanded = (key: string, expanded: boolean) => {
    setExpandedTaskKeys((previous) => {
      const next = new Set(previous);
      if (expanded) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  // 汇总统计
  const stats = groups.reduce(
    (acc, g) => {
      const status = getGroupFinalStatus(g, payload, isParentRunning);
      if (status === 'running') acc.running++;
      else if (status === 'failed') acc.failed++;
      else if (status === 'aborted') acc.aborted++;
      else acc.completed++;
      return acc;
    },
    { running: 0, completed: 0, failed: 0, aborted: 0 },
  );

  return (
    <div className="space-y-1">
      {/* 顶部汇总条 */}
      <div className="flex items-center gap-2 text-[11px] text-muted-foreground px-1 py-0.5">
        <span>
          {t('multitask.summary', {
            total: groups.length,
            completed: stats.completed,
            failed: stats.failed,
            aborted: stats.aborted,
            running: stats.running,
          })}
        </span>
      </div>

      {/* 每个 task 一组 */}
      {groups.map((group) => {
        const taskKey = group.taskIndex === undefined ? '__default__' : String(group.taskIndex);
        const status = getGroupFinalStatus(group, payload, isParentRunning);
        const title = group.description
          || (group.taskIndex === undefined ? t('multitask.task') : `${t('multitask.task')} #${group.taskIndex}`);
        const matched = payload?.results.find(r => r.index === group.taskIndex);
        return (
          <TaskGroupItem
            key={taskKey}
            group={group}
            title={title}
            status={status}
            parentStatus={parentStatus}
            matched={matched}
            onExpandedChange={(expanded) => setTaskExpanded(taskKey, expanded)}
          />
        );
      })}

      {/* 聚合 summary */}
      {payload?.summary && !isParentRunning && (
        <div className="mt-1 pt-1 border-t border-border/30">
          <div className="text-xs font-bold mb-0.5">{t('multitask.aggregated')}</div>
          <div className="text-sm">
            <MarkdownContent variant="simple">{payload.summary}</MarkdownContent>
          </div>
        </div>
      )}

      {expandedTaskKeys.size === 0 && <CollapseFooter onCollapse={onCollapseParent} />}
    </div>
  );
}

interface TaskGroupItemProps {
  group: TaskGroup;
  title: string;
  status: TaskGroupStatus;
  parentStatus: ChildToolStatus;
  matched?: MultiTaskSubtaskResult;
  onExpandedChange: (expanded: boolean) => void;
}

function TaskGroupItem({ group, title, status, parentStatus, matched, onExpandedChange }: TaskGroupItemProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const showMaxTurnsWarning = matched?.maxTurnsHit;
  const toolCount = matched?.toolsUsed?.length ?? group.blocks.filter(b => b.type === 'tool_use').length;
  const isAborted = status === 'aborted';
  const isFailed = status === 'failed';

  const setGroupExpanded = (next: boolean) => {
    setExpanded(next);
    onExpandedChange(next);
  };

  return (
    <div className={cn(
      "border rounded-sm bg-background/40",
      isFailed ? "border-status-error/30" : isAborted ? "border-status-warning/30" : "border-border/40",
    )}>
      <Button
        variant="ghost"
        onClick={() => setGroupExpanded(!expanded)}
        className="flex w-full items-center gap-2 h-6 px-2 py-0.5 text-xs hover:bg-muted/30 rounded-sm transition-colors justify-start"
      >
        <CaretRight
          size={11}
          className={cn(
            "shrink-0 text-muted-foreground transition-transform duration-200",
            expanded && "rotate-90"
          )}
        />
        <GroupStatusIcon status={status} />
        <span className="font-mono shrink-0 text-muted-foreground">
          {group.taskIndex === undefined ? '' : `#${group.taskIndex}`}
        </span>
        <span className="font-mono text-muted-foreground truncate flex-1 text-left">{title}</span>
        {matched && (
          <span className="text-[10px] text-muted-foreground/70 shrink-0">
            {toolCount > 0 ? t('multitask.toolsCount', { count: toolCount }) : ''}
          </span>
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
            <div className="px-2 pb-1.5 pt-0.5 border-t border-border/30">
              {/* 失败错误信息（红色） */}
              {isFailed && matched?.error && (
                <div className="text-xs text-status-error-foreground mb-1">{matched.error}</div>
              )}
              {/* 中止信息（琥珀色） */}
              {isAborted && (
                <div className="flex items-center gap-1 text-[11px] text-status-warning-foreground mb-1">
                  <Stop size={11} />
                  <span>{matched?.error || t('multitask.aborted')}</span>
                </div>
              )}
              {showMaxTurnsWarning && (
                <div className="flex items-center gap-1 text-[11px] text-status-warning-foreground mb-1">
                  <Warning size={11} />
                  <span>{t('multitask.maxTurnsHit')}</span>
                </div>
              )}
              {/* 子代理流内容 */}
              <div className="space-y-0.5 mt-0.5">
                {renderGroupBlocks(group.blocks, parentStatus)}
              </div>
              <CollapseFooter
                floating={status === 'running'}
                onCollapse={() => setGroupExpanded(false)}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
