'use client';

import { useState, useCallback, useRef, useEffect, useMemo, memo } from 'react';
import type { Message, TokenUsage, FileAttachment } from '@/types';
import {
  Message as AIMessage,
  MessageContent,
  MessageResponse,
} from '@/components/ai-elements/message';
import { Reasoning, ReasoningTrigger, ReasoningContent } from '@/components/ai-elements/reasoning';
import { Button } from "@/components/ui/button";
import { Copy, Check, CaretDown, CaretUp, Rewind, SpinnerGap, ArrowClockwise } from "@/components/ui/icon";
import { FileAttachmentDisplay } from './FileAttachmentDisplay';
import { parseDBDate } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';
import { parseContentBlocks, parseMessageFiles } from './message-parsers';
import { ToolCallBlock } from './ToolCallBlock';

interface MessageItemProps {
  message: Message;
  sessionId?: string;
  onRollback?: (keepUpToRowid: number, promptToRestore?: string | null) => void;
  canRollback?: boolean;
  onRegenerate?: () => void;
  canRegenerate?: boolean;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
    }
  }, [text]);

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={handleCopy}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-xs text-muted-foreground/60 hover:text-muted-foreground h-auto"
      title="Copy"
    >
      {copied ? (
        <Check size={12} className="text-status-success-foreground" />
      ) : (
        <Copy size={12} />
      )}
    </Button>
  );
}

interface RollbackPreview {
  deletedCount: number;
}

function RollbackButton({
  sessionId,
  rowid,
  onRollback,
}: {
  sessionId: string;
  rowid: number;
  onRollback: (keepUpToRowid: number, promptToRestore?: string | null) => void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<'idle' | 'preview' | 'loading' | 'done'>('idle');
  const [preview, setPreview] = useState<RollbackPreview | null>(null);

  const handleDryRun = useCallback(async () => {
    setState('loading');
    try {
      const res = await fetch('/api/chat/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, rowid, dryRun: true }),
      });
      const data = await res.json();
      if (data.success) {
        setPreview(data);
        setState('preview');
      } else {
        setState('idle');
      }
    } catch {
      setState('idle');
    }
  }, [sessionId, rowid]);

  const handleRollback = useCallback(async () => {
    setState('loading');
    try {
      const res = await fetch('/api/chat/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, rowid }),
      });
      const data = await res.json();
      if (data.success) {
        setState('done');
        onRollback(rowid, data.promptToRestore);
        setTimeout(() => setState('idle'), 3000);
      } else {
        setState('idle');
      }
    } catch {
      setState('idle');
    }
  }, [sessionId, rowid, onRollback]);

  if (state === 'done') {
    return (
      <span className="text-xs text-status-success-foreground">
        {t('messageList.rollbackDone' as TranslationKey)}
      </span>
    );
  }

  if (state === 'preview' && preview) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="text-xs text-muted-foreground">
          {t('messageList.rollbackPreview' as TranslationKey, { count: preview.deletedCount })}
        </span>
        <Button
          variant="link"
          size="xs"
          onClick={handleRollback}
          className="text-xs text-primary h-auto p-0"
        >
          {t('messageList.rollbackConfirm' as TranslationKey)}
        </Button>
        <Button
          variant="link"
          size="xs"
          onClick={() => setState('idle')}
          className="text-xs text-muted-foreground h-auto p-0"
        >
          {t('messageList.rollbackCancel' as TranslationKey)}
        </Button>
      </span>
    );
  }

  return (
    <Button
      variant="ghost"
      onClick={handleDryRun}
      disabled={state === 'loading'}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-xs text-muted-foreground/60 hover:text-muted-foreground h-auto"
      title={t('messageList.rollbackToHere' as TranslationKey)}
    >
      {state === 'loading' ? (
        <SpinnerGap size={12} className="animate-spin" />
      ) : (
        <Rewind size={12} />
      )}
    </Button>
  );
}

function RegenerateButton({ onRegenerate, disabled }: { onRegenerate: () => void; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="ghost"
      onClick={onRegenerate}
      disabled={disabled}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-xs text-muted-foreground/60 hover:text-muted-foreground h-auto"
      title={t('messageList.regenerate' as TranslationKey)}
    >
      <ArrowClockwise size={12} />
    </Button>
  );
}

function TokenUsageDisplay({ usage }: { usage: TokenUsage }) {
  const totalTokens = usage.input_tokens + usage.output_tokens;
  const costStr = usage.cost_usd !== undefined && usage.cost_usd !== null
    ? ` · $${usage.cost_usd.toFixed(4)}`
    : '';

  return (
    <span className="group/tokens relative cursor-default text-xs text-muted-foreground/50">
      <span>{totalTokens.toLocaleString()} tokens{costStr}</span>
      <span className="pointer-events-none absolute bottom-full left-0 mb-1.5 whitespace-nowrap rounded-md bg-popover px-2.5 py-1.5 text-[11px] text-popover-foreground shadow-md border border-border/50 opacity-0 group-hover/tokens:opacity-100 transition-opacity duration-150 z-50">
        In: {usage.input_tokens.toLocaleString()} · Out: {usage.output_tokens.toLocaleString()}
        {usage.cache_read_input_tokens ? ` · Cache: ${usage.cache_read_input_tokens.toLocaleString()}` : ''}
        {costStr}
      </span>
    </span>
  );
}

const COLLAPSE_HEIGHT = 300;

export const MessageItem = memo(function MessageItem({ message, sessionId, onRollback, canRollback, onRegenerate, canRegenerate }: MessageItemProps) {
  const isUser = message.role === 'user';

  const [isExpanded, setIsExpanded] = useState(false);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  const { text, reasoning, tools } = useMemo(() => {
    const blocks = parseContentBlocks(message.content);
    const textBlocks = blocks.filter(b => b.type === 'text');
    const reasoningBlocks = blocks.filter(b => b.type === 'reasoning');
    const toolUseBlocks = blocks.filter(b => b.type === 'tool_use');
    const toolResultBlocks = blocks.filter(b => b.type === 'tool_result');
    
    const text = textBlocks.map(b => b.content).join('\n');
    const reasoning = reasoningBlocks.map(b => b.content).join('\n');
    
    const toolMap = new Map<string, { name: string; input: unknown; result?: string; isError?: boolean }>();
    for (const t of toolUseBlocks) {
      toolMap.set(t.id, { name: t.name, input: t.input });
    }
    for (const r of toolResultBlocks) {
      const existing = toolMap.get(r.tool_use_id);
      if (existing) {
        existing.result = r.content;
        existing.isError = r.is_error;
      }
    }
    
    return { text, reasoning, tools: Array.from(toolMap.values()) };
  }, [message.content]);

  const { files, displayText } = useMemo(() => {
    if (isUser) {
      const { files, text: textWithoutFiles } = parseMessageFiles(text);
      return { files, displayText: textWithoutFiles };
    }
    return { files: [] as FileAttachment[], displayText: text };
  }, [text, isUser]);

  useEffect(() => {
    if (isUser && contentRef.current) {
      setIsOverflowing(contentRef.current.scrollHeight > COLLAPSE_HEIGHT);
    }
  }, [isUser, displayText]);

  const tokenUsage = useMemo<TokenUsage | null>(() => {
    if (!message.token_usage) return null;
    try {
      return JSON.parse(message.token_usage);
    } catch {
      return null;
    }
  }, [message.token_usage]);

  if (isUser && message.content.startsWith('[__IMAGE_GEN_NOTICE__')) {
    return null;
  }

  const timestamp = parseDBDate(message.created_at).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <AIMessage from={isUser ? 'user' : 'assistant'}>
      <MessageContent>
        {isUser && files.length > 0 && (
          <FileAttachmentDisplay files={files} />
        )}

        {!isUser && tools.length > 0 && (
          <div className="space-y-1">
            {tools.map((tool, i) => (
              <ToolCallBlock
                key={`tool-${i}`}
                toolName={tool.name}
                input={tool.input}
                status={tool.isError ? 'error' : 'success'}
                result={tool.result}
              />
            ))}
          </div>
        )}

        {!isUser && reasoning && (
          <Reasoning>
            <ReasoningTrigger />
            <ReasoningContent>{reasoning}</ReasoningContent>
          </Reasoning>
        )}

        {displayText && (
          isUser ? (
            <div className="relative">
              <div
                ref={contentRef}
                className="text-sm whitespace-pre-wrap break-words transition-[max-height] duration-300 ease-in-out overflow-hidden"
                style={
                  isOverflowing && !isExpanded
                    ? { maxHeight: `${COLLAPSE_HEIGHT}px` }
                    : undefined
                }
              >
                {displayText}
              </div>
              {isOverflowing && !isExpanded && (
                <div className="absolute bottom-0 left-0 right-0 h-16 bg-gradient-to-t from-secondary to-transparent pointer-events-none" />
              )}
              {isOverflowing && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsExpanded(!isExpanded)}
                  className="relative z-10 flex items-center gap-1 mt-1 text-xs text-muted-foreground hover:text-foreground h-auto px-1 py-0.5"
                >
                  {isExpanded ? (
                    <>
                      <CaretUp size={12} />
                      <span>收起</span>
                    </>
                  ) : (
                    <>
                      <CaretDown size={12} />
                      <span>展开</span>
                    </>
                  )}
                </Button>
              )}
            </div>
          ) : <AssistantContent displayText={displayText} messageId={message.id} sessionId={sessionId} />
        )}
      </MessageContent>

      <div className={`flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity duration-200 ${isUser ? 'justify-end' : ''}`}>
        {!isUser && <span className="text-xs text-muted-foreground/50">{timestamp}</span>}
        {!isUser && tokenUsage && <TokenUsageDisplay usage={tokenUsage} />}
        {isUser && canRollback && sessionId && onRollback && message._rowid && (
          <RollbackButton
            sessionId={sessionId}
            rowid={message._rowid}
            onRollback={onRollback}
          />
        )}
        {!isUser && canRegenerate && onRegenerate && (
          <RegenerateButton onRegenerate={onRegenerate} />
        )}
        {displayText && <CopyButton text={displayText} />}
      </div>
    </AIMessage>
  );
});

const AssistantContent = memo(function AssistantContent({ displayText }: { displayText: string; messageId: string; sessionId?: string }) {
  return useMemo(() => {
    if (!displayText) return null;
    return <MessageResponse>{displayText}</MessageResponse>;
  }, [displayText]);
});
