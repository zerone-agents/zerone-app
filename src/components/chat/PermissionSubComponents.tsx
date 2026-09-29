'use client';

import { useState } from 'react';
import {
  MessageResponse,
} from '@/components/ai-elements/message';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MarkdownContent } from '@/components/ui/markdown-content';
import { buildToolInputMarkdown, buildToolInputMarkdownForTool } from '@/lib/tool-input-format';
import { useTranslation } from '@/hooks/useTranslation';

interface ToolUseInfo {
  id: string;
  name: string;
  input: unknown;
}

function getMultiTaskTasks(input: Record<string, unknown>): unknown[] {
  return Array.isArray(input.tasks) ? input.tasks : [];
}

/** Shared by ToolCall and permission cards so MultiTask inputs stay identical. */
export function MultiTaskInputDisplay({ input }: { input: unknown }) {
  const { t } = useTranslation();
  const record = input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown> : {};
  const tasks = getMultiTaskTasks(record);
  const metadata = Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'tasks'));

  return (
    <div className="min-w-0 max-w-full space-y-2 pb-2">
      <div className="text-xs font-bold">{t('tool.input')}</div>
      {tasks.length === 0 ? (
        <pre className="whitespace-pre-wrap break-words rounded-md bg-muted/50 px-3 py-2 font-mono text-xs">
          {JSON.stringify(input, null, 2) ?? String(input)}
        </pre>
      ) : Object.keys(metadata).length > 0 && (
        <div className="text-xs">
          <MarkdownContent variant="simple">
            {buildToolInputMarkdown(metadata, { includeDescription: true })}
          </MarkdownContent>
        </div>
      )}
      {tasks.map((task, index) => {
        const fields = task && typeof task === 'object' && !Array.isArray(task)
          ? task as Record<string, unknown>
          : { value: task };
        const prompt = typeof fields.prompt === 'string' ? fields.prompt : '';
        const metadata = Object.fromEntries(
          Object.entries(fields).filter(([key, value]) => key !== 'prompt' || typeof value !== 'string'),
        );

        return (
          <div key={index} className="min-w-0 max-w-full space-y-1.5">
            <div className="text-xs">
              <div className="mb-1 font-medium text-foreground">Task {index + 1}</div>
              <MarkdownContent variant="simple">
                {buildToolInputMarkdown(metadata, { includeDescription: true })}
              </MarkdownContent>
            </div>
            {prompt && (
              <MarkdownContent variant="simple">
                {buildToolInputMarkdown({ content: prompt })}
              </MarkdownContent>
            )}
          </div>
        );
      })}
    </div>
  );
}

function extractPlanFilePath(toolUses: ToolUseInfo[]): string | null {
  for (let i = toolUses.length - 1; i >= 0; i--) {
    const tool = toolUses[i];
    const input = tool.input as Record<string, unknown>;
    if ((tool.name === 'Write' || tool.name === 'Edit') && typeof input.file_path === 'string') {
      const fp = input.file_path;
      if (fp.endsWith('.md') && (fp.includes('plans/') || fp.includes('plans\\'))) {
        return fp;
      }
    }
  }
  return null;
}

export function ExitPlanModeUI({
  toolInput,
  toolUses,
  onApprove,
  onDeny,
  onDenyWithMessage,
}: {
  toolInput: Record<string, unknown>;
  toolUses: ToolUseInfo[];
  onApprove: () => void;
  onDeny: () => void;
  onDenyWithMessage: (message: string) => void;
}) {
  const { t } = useTranslation();
  const [planOpen, setPlanOpen] = useState(false);
  const [planContent, setPlanContent] = useState<string | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [feedback, setFeedback] = useState('');
  const planFilePath = extractPlanFilePath(toolUses);
  const allowedPrompts = (toolInput.allowedPrompts || []) as Array<{
    tool: string;
    prompt: string;
  }>;

  return (
    <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4">
      <div className="flex items-center gap-2">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-primary"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
        <span className="text-sm font-medium">{t('permission.planComplete')}</span>
      </div>
      {allowedPrompts.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">{t('permission.requestedPermissions')}</p>
          <ul className="space-y-0.5">
            {allowedPrompts.map((p, i) => (
              <li key={i} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">{p.tool}</span>
                <span>{p.prompt}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={onDeny}
          className="text-xs"
        >
          {t('permission.reject')}
        </Button>
        {planFilePath && (
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              setPlanLoading(true);
              try {
                const res = await fetch(`/api/files/preview?path=${encodeURIComponent(planFilePath)}&maxLines=1000`);
                if (res.ok) {
                  const data = await res.json();
                  setPlanContent(data.preview?.content || t('permission.failedToLoadPlan'));
                } else {
                  setPlanContent(t('permission.failedToLoadPlan'));
                }
              } catch {
                setPlanContent(t('permission.failedToLoadPlan'));
              }
              setPlanLoading(false);
              setPlanOpen(true);
            }}
            disabled={planLoading}
            className="border-primary/30 text-xs text-primary hover:bg-primary/10"
          >
            {planLoading ? t('common.loading') : t('permission.viewPlan')}
          </Button>
        )}
        <Button
          size="sm"
          onClick={onApprove}
          className="text-xs"
        >
          {t('permission.approveExecute')}
        </Button>
      </div>
      <div className="flex gap-2">
        <Input
          type="text"
          placeholder={t('permission.feedbackPlaceholder')}
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && feedback.trim()) {
              onDenyWithMessage(feedback.trim());
            }
          }}
          className="flex-1 text-xs"
        />
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (feedback.trim()) onDenyWithMessage(feedback.trim());
          }}
          disabled={!feedback.trim()}
          className="text-xs"
        >
          {t('permission.doThisInstead')}
        </Button>
      </div>

      {planOpen && planContent && (
        <Dialog open={planOpen} onOpenChange={setPlanOpen}>
          <DialogContent className="max-w-4xl h-[80vh] flex flex-col">
            <DialogHeader>
              <DialogTitle>{t('permission.planTitle')}</DialogTitle>
              <DialogDescription className="sr-only">{t('permission.planDescription')}</DialogDescription>
            </DialogHeader>
            <div className="overflow-y-auto flex-1 min-h-0">
              <MessageResponse>{planContent}</MessageResponse>
            </div>
            <DialogFooter showCloseButton />
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

export function ToolInputDisplay({ input, toolName }: { input: Record<string, unknown>; toolName?: string }) {
  if (toolName?.toLowerCase() === 'multitask') {
    return <MultiTaskInputDisplay input={input} />;
  }
  const md = buildToolInputMarkdownForTool(toolName ?? '', input);
  if (!md) return null;
  return (
    <div className="mt-1 w-full min-w-0 max-w-full">
      <MarkdownContent variant="simple">{md}</MarkdownContent>
    </div>
  );
}

export type { ToolUseInfo };
