'use client';

import { useState, useRef, useEffect, useMemo, memo } from 'react';
import type { Message } from '@/types';
import {
  Message as AIMessage,
  MessageContent,
} from '@/components/ai-elements/message';
import { Button } from "@/components/ui/button";
import { CaretDown, CaretUp, WarningCircle } from "@/components/ui/icon";
import { FileAttachmentDisplay } from './FileAttachmentDisplay';
import { SkillCard } from './MessageInputParts';
import { parseContentBlocks, parseMessageFiles } from './message-parsers';
import { CopyButton, RollbackButton } from './message-actions';

interface MessageItemProps {
  message: Message;
  sessionId?: string;
  onRollback?: (keepUpToRowid: number, promptToRestore?: string | null) => void;
  canRollback?: boolean;
}

const COLLAPSE_HEIGHT = 300;

export const MessageItem = memo(function MessageItem({ message, sessionId, onRollback, canRollback }: MessageItemProps) {
  const isUser = message.role === 'user';
  const isError = message.role === 'error';

  const [isExpanded, setIsExpanded] = useState(false);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  const blocks = useMemo(() => parseContentBlocks(message.content), [message.content]);

  const userTextBlock = useMemo(() => {
    if (!isUser) return null;
    const textBlock = blocks.find(b => b.type === 'text');
    if (!textBlock) return null;
    const { files, text } = parseMessageFiles(textBlock.content);
    return { files, text };
  }, [blocks, isUser]);

  const skillName = useMemo(() => {
    if (!isUser) return null;
    const skillBlock = blocks.find(b => b.type === 'skill');
    return skillBlock && 'name' in skillBlock ? (skillBlock as { type: 'skill'; name: string }).name : null;
  }, [blocks, isUser]);

  const textForCopy = userTextBlock?.text ?? '';

  useEffect(() => {
    if (isUser && contentRef.current) {
      setIsOverflowing(contentRef.current.scrollHeight > COLLAPSE_HEIGHT);
    }
  }, [isUser, userTextBlock?.text]);

  if (isUser && message.content.startsWith('[__IMAGE_GEN_NOTICE__')) {
    return null;
  }

  return (
    <AIMessage from={isUser ? 'user' : 'assistant'}>
      <MessageContent>
        {isError && (
          <div className="flex items-start gap-2 rounded-md border border-status-error-border bg-status-error-muted/30 px-3 py-2 text-sm text-status-error-foreground">
            <WarningCircle size={16} className="mt-0.5 shrink-0" />
            <span className="whitespace-pre-wrap break-words">{message.content}</span>
          </div>
        )}

        {isUser && skillName && (
          <SkillCard name={skillName} />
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

        </MessageContent>

      <div className={`flex items-center gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity duration-200 ${isUser ? 'justify-end' : ''}`}>
        {isUser && canRollback && sessionId && onRollback && message._rowid && (
          <RollbackButton
            sessionId={sessionId}
            rowid={message._rowid}
            onRollback={onRollback}
          />
        )}
        {textForCopy && <CopyButton text={textForCopy} />}
      </div>
    </AIMessage>
  );
});
