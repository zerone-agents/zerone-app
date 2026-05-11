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
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';

interface ToolUseInfo {
  id: string;
  name: string;
  input: unknown;
}

const MAX_INPUT_LINES = 8;
const MAX_INPUT_CHARS = 500;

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

export function ToolInputDisplay({ input }: { input: Record<string, unknown> }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  const formatToolInput = (inp: Record<string, unknown>): string => {
    if (inp.command) {
      const cmd = String(inp.command);
      const extraKeys = Object.keys(inp).filter(k => k !== 'command' && k !== 'description');
      if (extraKeys.length > 0) {
        return JSON.stringify(inp, null, 2);
      }
      return cmd;
    }
    if (inp.file_path) {
      const keys = Object.keys(inp);
      if (keys.length === 1) return String(inp.file_path);
      return JSON.stringify(inp, null, 2);
    }
    if (inp.path) {
      const keys = Object.keys(inp);
      if (keys.length === 1) return String(inp.path);
      return JSON.stringify(inp, null, 2);
    }
    return JSON.stringify(inp, null, 2);
  };

  const formatted = formatToolInput(input);
  const lineCount = formatted.split('\n').length;
  const isTruncated = lineCount > MAX_INPUT_LINES || formatted.length > MAX_INPUT_CHARS;

  const displayText = !expanded && isTruncated
    ? formatted.slice(0, MAX_INPUT_CHARS).split('\n').slice(0, MAX_INPUT_LINES).join('\n') + '\n…'
    : formatted;

  return (
    <div className="mt-1 overflow-hidden rounded bg-muted/50">
      <pre className={cn(
        "overflow-x-auto whitespace-pre-wrap break-all px-3 py-2 font-mono text-xs",
        !expanded && "max-h-[10rem]"
      )}>
        {displayText}
      </pre>
      {isTruncated && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => setExpanded(!expanded)}
          className="w-full border-t border-border/30 px-3 py-1 text-[10px] text-muted-foreground hover:bg-muted/80 transition-colors"
        >
          {expanded ? `▲ ${t('common.collapse')}` : `▼ ${t('common.showMore')}`}
        </Button>
      )}
    </div>
  );
}

export type { ToolUseInfo };
