'use client';

import { useState, createElement } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { type Icon, File, NotePencil, Terminal, MagnifyingGlass, Wrench, SpinnerGap, CheckCircle, XCircle, CaretRight } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { CodeBlock } from '@/components/ai-elements/code-block';

type ToolCategory = 'read' | 'write' | 'bash' | 'search' | 'other';
type ToolStatus = 'running' | 'success' | 'error' | 'denied';

interface ToolCallBlockProps {
  toolName: string;
  toolId: string;
  input: unknown;
  status: ToolStatus;
  result?: string;
}

function getToolCategory(name: string): ToolCategory {
  const lower = name.toLowerCase();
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
    case 'read': return File;
    case 'write': return NotePencil;
    case 'bash': return Terminal;
    case 'search': return MagnifyingGlass;
    case 'other': return Wrench;
  }
}

function extractFilename(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

function getToolSummary(name: string, input: unknown, category: ToolCategory): string {
  const inp = input as Record<string, unknown> | undefined;
  if (!inp) return name;

  switch (category) {
    case 'read':
    case 'write': {
      const path = (inp.file_path || inp.path || inp.filePath || '') as string;
      return path ? extractFilename(path) : name;
    }
    case 'bash': {
      const cmd = (inp.command || inp.cmd || '') as string;
      if (cmd) return cmd.length > 60 ? cmd.slice(0, 57) + '...' : cmd;
      return name;
    }
    case 'search': {
      const pattern = (inp.pattern || inp.query || inp.glob || '') as string;
      return pattern ? `"${pattern.length > 50 ? pattern.slice(0, 47) + '...' : pattern}"` : name;
    }
    default:
      return name;
  }
}

function StatusDot({ status }: { status: ToolStatus }) {
  switch (status) {
    case 'running':
      return <SpinnerGap size={14} className="shrink-0 animate-spin text-muted-foreground/50" />;
    case 'success':
      return <CheckCircle size={14} className="shrink-0 text-green-500" />;
    case 'error':
    case 'denied':
      return <XCircle size={14} className="shrink-0 text-red-500" />;
  }
}

export function ToolCallBlock({ toolName, toolId: _toolId, input, status, result }: ToolCallBlockProps) {
  const category = getToolCategory(toolName);
  const toolIcon = getToolIcon(category);
  const summary = getToolSummary(toolName, input, category);
  const [expanded, setExpanded] = useState(false);

  const label = category === 'bash' ? '' : toolName;

  return (
    <div className="w-full">
      <Button
        variant="ghost"
        onClick={() => setExpanded(!expanded)}
        className={cn(
          "flex w-full items-center gap-2 px-2 py-1 min-h-[28px] text-xs hover:bg-muted/30 rounded-sm transition-colors justify-start",
          status === 'error' && "bg-destructive/5"
        )}
      >
        <CaretRight
          size={12}
          className={cn(
            "shrink-0 text-muted-foreground/60 transition-transform duration-200",
            expanded && "rotate-90"
          )}
        />
        {createElement(toolIcon, { size: 14, className: "shrink-0 text-muted-foreground" })}
        {label && (
          <span className="font-medium text-muted-foreground shrink-0">{label}</span>
        )}
        <span className="font-mono text-muted-foreground/60 truncate flex-1">
          {summary}
        </span>
        <StatusDot status={status} />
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
                status === 'error' ? "border-destructive/50" : "border-border/50"
              )}>
                <CodeBlock code={JSON.stringify(input, null, 2)} language="json" />
                {result && (
                  <div className="mt-1 pt-1 border-t border-border/30">
                    <div className="text-xs text-muted-foreground/60 mb-0.5">Result</div>
                    <CodeBlock
                      code={result.length > 5000 ? result.slice(0, 5000) + '\n...(truncated)' : result}
                      language="json"
                    />
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
