'use client';

import { useState, useRef, useEffect, useMemo, memo } from 'react';
import type { Message } from '@/types';
import {
  Message as AIMessage,
  MessageContent,
  MessageResponse,
} from '@/components/ai-elements/message';
import { Reasoning, ReasoningTrigger, ReasoningContent } from '@/components/ai-elements/reasoning';
import { Button } from "@/components/ui/button";
import { CaretDown, CaretUp, WarningCircle } from "@/components/ui/icon";
import { FileAttachmentDisplay } from './FileAttachmentDisplay';
import { parseDBDate } from '@/lib/utils';
import { parseContentBlocks, parseMessageFiles, type ParsedContentBlock } from './message-parsers';
import { ToolCallBlock } from './ToolCallBlock';
import { CopyButton, RollbackButton, RegenerateButton } from './message-actions';

interface MessageItemProps {
  message: Message;
  sessionId?: string;
  onRollback?: (keepUpToRowid: number, promptToRestore?: string | null) => void;
  canRollback?: boolean;
  onRegenerate?: () => void;
  canRegenerate?: boolean;
}

type MergedBlock = ParsedContentBlock | { type: 'tool_call'; id: string; name: string; input: unknown; result?: string; isError?: boolean };

const COLLAPSE_HEIGHT = 300;

export const MessageItem = memo(function MessageItem({ message, sessionId, onRollback, canRollback, onRegenerate, canRegenerate }: MessageItemProps) {
  const isUser = message.role === 'user';
  const isError = message.role === 'error';

  const [isExpanded, setIsExpanded] = useState(false);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  const blocks = useMemo(() => parseContentBlocks(message.content), [message.content]);

  const mergedBlocks = useMemo(() => {
    const result: MergedBlock[] = [];
    const toolUseIds = new Set(blocks.filter(b => b.type === 'tool_use').map(b => b.id));
    
    for (const block of blocks) {
      if (block.type === 'tool_result') {
        if (toolUseIds.has(block.tool_use_id)) continue;
        result.push({
          type: 'tool_call',
          id: block.tool_use_id,
          name: 'orphan_result',
          input: {},
          result: block.content,
          isError: block.is_error,
        });
      } else if (block.type === 'tool_use') {
        const resultBlock = blocks.find(
          (b): b is { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean } =>
            b.type === 'tool_result' && b.tool_use_id === block.id
        );
        result.push({
          type: 'tool_call',
          id: block.id,
          name: block.name,
          input: block.input,
          result: resultBlock?.content,
          isError: resultBlock?.is_error,
        });
      } else {
        result.push(block);
      }
    }
    return result;
  }, [blocks]);

  const userTextBlock = useMemo(() => {
    if (!isUser) return null;
    const textBlock = blocks.find(b => b.type === 'text');
    if (!textBlock) return null;
    const { files, text } = parseMessageFiles(textBlock.content);
    return { files, text };
  }, [blocks, isUser]);

  const textForCopy = useMemo(() => {
    if (isUser) return userTextBlock?.text ?? '';
    return blocks
      .filter(b => b.type === 'text')
      .map(b => b.content)
      .join('\n');
  }, [blocks, isUser, userTextBlock]);

  useEffect(() => {
    if (isUser && contentRef.current) {
      setIsOverflowing(contentRef.current.scrollHeight > COLLAPSE_HEIGHT);
    }
  }, [isUser, userTextBlock?.text]);

  if (isUser && message.content.startsWith('[__IMAGE_GEN_NOTICE__')) {
    return null;
  }

  const timestamp = parseDBDate(message.created_at).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <AIMessage from={isUser ? 'user' : isError ? 'assistant' : 'assistant'}>
      <MessageContent>
        {isError && (
          <div className="flex items-start gap-2 rounded-md border border-status-error-border bg-status-error-muted/30 px-3 py-2 text-sm text-status-error-foreground">
            <WarningCircle size={16} className="mt-0.5 shrink-0" />
            <span className="whitespace-pre-wrap break-words">{message.content}</span>
          </div>
        )}

        {isUser && userTextBlock && userTextBlock.files.length > 0 && (
          <FileAttachmentDisplay files={userTextBlock.files} />
        )}

        {isUser && userTextBlock && userTextBlock.text && (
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
              {userTextBlock.text}
            </div>
            {isOverflowing && !isExpanded && (
              <div className="absolute bottom-0 left-0 right-0 h-16 bg-gradient-to-t from-secondary to-transparent pointer-events-none" />
            )}
            {isOverflowing && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setIsExpanded(!isExpanded)}
                className="relative z-10 flex items-center gap-1 mt-1 text-xs text-muted-foreground hover:text-foreground h-auto px-1 py-0.5 justify-start"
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
        )}

        {!isUser && !isError && mergedBlocks.map((block, i) => {
          if (block.type === 'text') {
            return <AssistantContent key={`b-${i}`} displayText={block.content} messageId={message.id} sessionId={sessionId} />;
          }
          if (block.type === 'reasoning') {
            return (
              <Reasoning key={`b-${i}`}>
                <ReasoningTrigger />
                <ReasoningContent>{block.content}</ReasoningContent>
              </Reasoning>
            );
          }
          if (block.type === 'tool_call') {
            const status = block.isError ? 'error' : 'success';
            return (
              <ToolCallBlock
                key={`b-${i}`}
                toolName={block.name}
                input={block.input}
                status={status}
                result={block.result}
              />
            );
          }
          return null;
        })}
      </MessageContent>

      <div className={`flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity duration-200 ${isUser ? 'justify-end' : ''}`}>
        {!isUser && !isError && <span className="text-xs text-muted-foreground/50">{timestamp}</span>}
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
        {textForCopy && <CopyButton text={textForCopy} />}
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
