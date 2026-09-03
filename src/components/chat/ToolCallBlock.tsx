'use client';

import { useEffect, useState, createElement, Fragment } from 'react';
import Ansi from 'ansi-to-react';
import { type Icon, File as FileIcon, NotePencil, Terminal, MagnifyingGlass, Wrench, Plug, SpinnerGap, CheckCircle, XCircle, CaretRight, Brain } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { MarkdownContent } from '@/components/ui/markdown-content';
import { buildToolInputMarkdownForTool } from '@/lib/tool-input-format';
import { Reasoning, ReasoningTrigger, ReasoningContent } from '@/components/ai-elements/reasoning';
import { MessageResponse } from '@/components/ai-elements/message';
import { EditDiffViewer } from './EditDiffViewer';
import { useTranslation } from '@/hooks/useTranslation';
import type { StreamingBlock } from '@/types';
import { MultiTaskChildrenView } from './MultiTaskChildrenView';
import { MultiTaskInputDisplay } from './PermissionSubComponents';
import { getSkillToolSummary } from '@/lib/tool-call-summary';
import { ControlledWorkDetailView, useWorkDetailTrigger } from './WorkDetailView';

type ToolCategory = 'read' | 'write' | 'bash' | 'search' | 'agent' | 'mcp' | 'other';
type ToolStatus = 'running' | 'success' | 'error' | 'denied';

interface ToolCallBlockProps {
  toolName: string;
  input: unknown;
  status: ToolStatus;
  result?: string;
  metadata?: unknown;
  subagentChildren?: StreamingBlock[];
  defaultExpanded?: boolean;
  rowTone?: 'muted' | 'foreground';
}

function getToolCategory(name: string): ToolCategory {
  const lower = name.toLowerCase();
  if (lower.startsWith('mcp__')) return 'mcp';
  if (lower === 'task') return 'agent';
  if (lower === 'multitask') return 'agent';
  if (lower === 'read' || lower === 'readfile' || lower === 'read_file') return 'read';
  if (
    lower === 'write' || lower === 'edit' || lower === 'writefile' ||
    lower === 'write_file' || lower === 'create_file' || lower === 'createfile'
  ) return 'write';
  if (
    lower === 'bash' || lower === 'execute' || lower === 'run' ||
    lower === 'shell' || lower === 'execute_command'
  ) return 'bash';
  if (
    lower === 'search' || lower === 'glob' || lower === 'grep' ||
    lower === 'find_files' || lower === 'search_files'
  ) return 'search';
  return 'other';
}

function getToolIcon(category: ToolCategory): Icon {
  switch (category) {
    case 'read': return FileIcon;
    case 'write': return NotePencil;
    case 'bash': return Terminal;
    case 'search': return MagnifyingGlass;
    case 'agent': return Brain;
    case 'mcp': return Plug;
    case 'other': return Wrench;
  }
}

function extractFilename(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

function safeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function getToolSummary(name: string, input: unknown, category: ToolCategory): string {
  const skillSummary = getSkillToolSummary(name, input);
  if (skillSummary) return skillSummary;

  const inp = input as Record<string, unknown> | undefined;
  if (!inp) return name;

  switch (category) {
    case 'agent': {
      // MultiTask：input 为 { tasks: [...], aggregate?: bool }
      if (name === 'MultiTask' || name === 'multitask') {
        const tasks = Array.isArray(inp.tasks) ? inp.tasks : [];
        if (tasks.length > 0) {
          const firstDesc = safeString(
            (tasks[0] as Record<string, unknown> | undefined)?.description,
          );
          if (tasks.length === 1) return firstDesc || '1 subtask';
          return `${firstDesc ? firstDesc + ' + ' : ''}${tasks.length} subtasks`;
        }
        return name;
      }
      const desc = safeString(inp.description);
      const subagentType = safeString(inp.subagent_type);
      return desc || subagentType || name;
    }
    case 'read':
    case 'write': {
      const path =
        safeString(inp.file_path) || safeString(inp.path) || safeString(inp.filePath);
      return path ? extractFilename(path) : name;
    }
    case 'bash': {
      const shellTag = safeString(inp.shell).length > 0 ? `[${safeString(inp.shell)}] ` : '';
      const budget = 60 - shellTag.length;
      const desc = safeString(inp.description);
      const cmd = safeString(inp.command) || safeString(inp.cmd);
      const text = desc || cmd;
      if (text) {
        const trimmed = text.length > budget ? text.slice(0, budget - 3) + '...' : text;
        return shellTag + trimmed;
      }
      return name;
    }
    case 'search': {
      const pattern =
        safeString(inp.pattern) || safeString(inp.query) || safeString(inp.glob);
      return pattern ? `"${pattern.length > 50 ? pattern.slice(0, 47) + '...' : pattern}"` : name;
    }
    case 'mcp': {
      // mcp__{server}__{tool} → {tool}（server 名可能含 '-'，但不含 '__'）
      const parts = name.split('__');
      return parts.length >= 3 ? parts.slice(2).join('__') : name;
    }
    default:
      return name;
  }
}

function getToolPendingKey(name: string): string {
  const lower = name.toLowerCase();
  if (lower.startsWith('mcp__')) return 'tool.pending.mcp';
  if (lower === 'bash' || lower === 'execute' || lower === 'run' || lower === 'shell') return 'tool.pending.bash';
  if (lower === 'read' || lower === 'readfile') return 'tool.pending.read';
  if (lower === 'write' || lower === 'writefile') return 'tool.pending.write';
  if (lower === 'edit') return 'tool.pending.edit';
  if (lower === 'glob' || lower === 'find_files') return 'tool.pending.glob';
  if (lower === 'grep' || lower === 'search_files') return 'tool.pending.grep';
  if (lower === 'task') return 'tool.pending.agent';
  return 'tool.pending.default';
}

export function PendingToolIndicator({ toolName, rowTone = 'muted' }: { toolName: string; rowTone?: 'muted' | 'foreground' }) {
  const { t } = useTranslation();
  const key = getToolPendingKey(toolName);
  const label = key === 'tool.pending.default'
    ? t('tool.pending.default').replace('{tool}', toolName)
    : t(key as Parameters<typeof t>[0]);
  return (
    <div className={cn('flex h-7 items-center gap-2 px-2 text-xs', rowTone === 'foreground' ? 'text-foreground' : 'text-muted-foreground')}>
      <SpinnerGap size={14} className="shrink-0 animate-spin" />
      <span>{label}</span>
    </div>
  );
}

function StatusDot({ status }: { status: ToolStatus }) {
  switch (status) {
    case 'running':
      return <SpinnerGap size={14} className="shrink-0 animate-spin text-muted-foreground" />;
    case 'success':
      return <CheckCircle size={14} className="shrink-0 text-status-success-foreground" />;
    case 'error':
    case 'denied':
      return <XCircle size={14} className="shrink-0 text-status-error-foreground" />;
  }
}

export function ToolCallBlock({ toolName, input, status, result, metadata, subagentChildren, defaultExpanded, rowTone = 'muted' }: ToolCallBlockProps) {
  const { t } = useTranslation();
  const category = getToolCategory(toolName);
  const toolIcon = getToolIcon(category);
  const summary = getToolSummary(toolName, input, category);
  const detail = useWorkDetailTrigger();
  const hasChildren = subagentChildren && subagentChildren.length > 0;
  const isRunning = status === 'running';
  const isMultiTask = toolName.toLowerCase() === 'multitask';
  const isEdit = toolName.toLowerCase() === 'edit';

  const [resultLimit, setResultLimit] = useState(1000);
  const resultHasMore = result && result.length > resultLimit;
  const resultDisplay = result
    ? result.slice(0, resultLimit) + (resultHasMore ? '\n...(truncated)' : '')
    : undefined;

  const label = category === 'mcp' ? 'MCP' : toolName;
  const rowForeground = rowTone === 'foreground';

  useEffect(() => {
    if (defaultExpanded) detail.open();
  }, [defaultExpanded, detail]);

  const getChildToolStatus = (childToolId: string): ToolStatus => {
    if (!subagentChildren) return status === 'error' ? 'error' : 'running';
    const hasResult = subagentChildren.some((b: StreamingBlock) => b.toolId === childToolId && b.type === 'tool_result');
    if (!hasResult) return status === 'error' ? 'error' : 'running';
    const resultBlock = subagentChildren.find((b: StreamingBlock) => b.toolId === childToolId && b.type === 'tool_result');
    return resultBlock?.isError ? 'error' : 'success';
  };

  const renderResult = (showInput = true) => (
    <>
      {showInput && <MarkdownContent variant="simple">{buildToolInputMarkdownForTool(toolName, input)}</MarkdownContent>}
      {resultDisplay && (() => {
        const looksLikeJson = (() => { try { JSON.parse(resultDisplay); return true; } catch { return false; } })();
        const escaped = resultDisplay.replace(/```/g, '\\`\\`\\`');
        const lang = looksLikeJson ? 'json' : 'text';
        const showMoreLabel = t('tool.showMore');
        return (
          <div className="mt-1 pt-1 border-t border-border/30">
            <div className="text-xs font-bold mb-0.5">{t('tool.result')}</div>
            {category === 'bash' ? (
              <pre className="whitespace-pre-wrap break-words rounded-md bg-muted/50 px-3 py-2 font-mono text-[12px]">
                <Ansi>{resultDisplay}</Ansi>
              </pre>
            ) : (
              <MarkdownContent
                variant="simple"
                className="text-[12px] [&_code]:text-[12px] [&_pre]:text-[12px]"
              >
                {`\`\`\`${lang}\n${escaped}\n\`\`\``}
              </MarkdownContent>
            )}
            {resultHasMore && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setResultLimit((prev) => prev + 2000)}
                className="mb-1 h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                {showMoreLabel}
              </Button>
            )}
          </div>
        );
      })()}
    </>
  );

  return (
    <div className="w-full">
      <Button
        variant="ghost"
        onClick={detail.open}
        className={cn(
          "flex w-full items-center gap-2 h-7 px-2 py-1 text-xs hover:bg-muted/30 rounded-sm transition-colors justify-start",
          status === 'error' && "bg-destructive/5",
          category === 'agent' && "bg-primary/5"
        )}
      >
        <CaretRight
          size={12}
          className={cn(
            rowForeground ? 'text-foreground' : 'text-muted-foreground',
            "shrink-0 transition-transform duration-200",
            detail.isOpen && "rotate-90"
          )}
        />
        {createElement(toolIcon, { size: 14, className: cn('shrink-0', rowForeground ? 'text-foreground' : 'text-muted-foreground', !rowForeground && category === 'agent' && 'text-primary') })}
        {label && (
          <span className={cn('shrink-0 font-mono', rowForeground ? 'text-foreground' : category === 'agent' ? 'text-primary' : 'text-muted-foreground')}>{label}</span>
        )}
        <span className={cn('flex-1 truncate font-mono', rowForeground ? 'text-foreground' : 'text-muted-foreground')}>
          {summary}
        </span>
        <StatusDot status={status} />
      </Button>

      <ControlledWorkDetailView
        detailId={detail.id}
        isStreaming={isRunning}
        title={(
          <span className="flex min-w-0 items-center gap-2">
            {createElement(toolIcon, { size: 14, className: cn('shrink-0 text-muted-foreground', category === 'agent' && 'text-primary') })}
            <span className={cn('shrink-0 font-mono', category === 'agent' ? 'text-primary' : 'text-muted-foreground')}>{label}</span>
            <span className="truncate font-mono text-muted-foreground">{summary}</span>
            <StatusDot status={status} />
          </span>
        )}
      >
              <div className={cn(
                "border-l-2 pl-3 py-1",
                status === 'error' ? "border-destructive/50" : category === 'agent' ? "border-primary/30" : "border-border/50"
              )}>
                {isMultiTask && category === 'agent' ? (
                  isRunning ? (hasChildren ? (
                    <div className="space-y-0.5">
                      <MultiTaskChildrenView
                        subagentChildren={subagentChildren!}
                        parentStatus={status}
                        finalResult={result}
                        isParentRunning={isRunning}
                      />
                    </div>
                    ) : null) : (
                    <>
                      <MultiTaskInputDisplay input={input as Record<string, unknown>} />
                      {renderResult(false)}
                    </>
                  )
                ) : category === 'agent' && isRunning && hasChildren ? (
                  <div className="space-y-0.5">
                    {subagentChildren!.filter((b: StreamingBlock) => b.type !== 'tool_result').map((block: StreamingBlock) => {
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
                          const childResult = subagentChildren!.find(
                            (b: StreamingBlock) => b.type === 'tool_result' && b.toolId === block.toolId
                          );
                          return (
                            <ToolCallBlock
                              key={block.id}
                              toolName={block.toolName!}
                              input={JSON.parse(block.content)}
                              status={getChildToolStatus(block.toolId!)}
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
                    })}
                  </div>
                ) : (
                  renderResult()
                )}
                {category === 'write' && <EditDiffViewer metadata={metadata} />}
              </div>
      </ControlledWorkDetailView>

      {isEdit && (
        <div className="ml-1.5 border-l-2 border-border/50 pl-2">
          <EditDiffViewer metadata={metadata} />
        </div>
      )}
    </div>
  );
}
