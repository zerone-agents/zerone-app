'use client';

import { useState, useRef, useEffect, useMemo, memo } from 'react';
import type { Message } from '@/types';
import {
  Message as AIMessage,
  MessageContent,
} from '@/components/ai-elements/message';
import { Button } from "@/components/ui/button";
import { CaretDown, CaretUp } from "@/components/ui/icon";
import { useTranslation } from "@/hooks/useTranslation";
import { FileAttachmentDisplay } from './FileAttachmentDisplay';
import { SkillCard, type RestoreInput } from './MessageInputParts';
import { parseContentBlocks, parseMessageFiles } from './message-parsers';
import { CopyButton, RollbackButton } from './message-actions';
import { parseDBDate } from '@/lib/utils';
import { ChatErrorMessage } from './ChatErrorMessage';

interface MessageItemProps {
  message: Message;
  sessionId?: string;
  onRollback?: (promptToRestore?: string | null) => void;
  canRollback?: boolean;
  onRestoreInput?: RestoreInput;
}

const COLLAPSE_HEIGHT = 300;

export const MessageItem = memo(function MessageItem({ message, sessionId, onRollback, canRollback, onRestoreInput }: MessageItemProps) {
  const { t } = useTranslation();
  const isUser = message.role === 'user';
  const isError = message.role === 'error';

  const [isExpanded, setIsExpanded] = useState(false);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  const sdkUser = isUser && !!message.sdk_message_id && !message._recoveredInput;
  const blocks = useMemo(() => parseContentBlocks(message.content, { sdkUser }), [message.content, sdkUser]);

  const userTextBlock = useMemo(() => {
    if (!isUser) return null;
    const textBlock = blocks.find(b => b.type === 'text');
    if (!textBlock) return null;
    // A typed <!--files:...--> is not permission to load a local file.
    return message._recoveredInput && !message._recoveredInput.hasAttachments
      ? { files: [], text: textBlock.content }
      : parseMessageFiles(textBlock.content);
  }, [blocks, isUser, message._recoveredInput]);

  const skillName = useMemo(() => {
    if (!isUser) return null;
    const skillBlock = blocks.find(b => b.type === 'skill');
    return skillBlock && 'name' in skillBlock ? (skillBlock as { type: 'skill'; name: string }).name : null;
  }, [blocks, isUser]);

  const textForCopy = userTextBlock?.text ?? '';
  const timestamp = useMemo(() => {
    if (!message.created_at) return undefined;

    const sentAt = parseDBDate(message.created_at);
    const now = new Date();
    const time = sentAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const isToday = sentAt.getFullYear() === now.getFullYear()
      && sentAt.getMonth() === now.getMonth()
      && sentAt.getDate() === now.getDate();

    return isToday
      ? time
      : `${String(sentAt.getMonth() + 1).padStart(2, '0')}/${String(sentAt.getDate()).padStart(2, '0')} ${time}`;
  }, [message.created_at]);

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
        {isError && <ChatErrorMessage content={message.content} />}

        {isUser && skillName && (
          <SkillCard name={skillName} />
        )}

        {isUser && userTextBlock && userTextBlock.files.length > 0 && (
          <FileAttachmentDisplay files={userTextBlock.files} sessionId={sessionId} />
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
            {isOverflowing && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setIsExpanded(!isExpanded)}
                className="relative z-10 flex items-center gap-1 mt-1 text-xs text-muted-foreground hover:text-foreground h-auto !px-0 py-0.5 justify-start hover:bg-transparent"
              >
                {isExpanded ? (
                  <>
                    <CaretUp size={12} />
                    <span>{t('message.showLess')}</span>
                  </>
                ) : (
                  <>
                    <CaretDown size={12} />
                    <span>{t('message.showMore')}</span>
                  </>
                )}
              </Button>
            )}
          </div>
        )}

        </MessageContent>

      {isUser && message._recoveredInput && (
        <div className="flex flex-wrap items-center justify-end gap-x-2 text-xs text-muted-foreground">
          <span>{t('message.keptLocally')}</span>
          <Button type="button" variant="link" size="xs" className="h-auto cursor-pointer p-0 text-xs"
            disabled={!onRestoreInput || !userTextBlock}
            onClick={() => userTextBlock && onRestoreInput?.({ ...userTextBlock, skillName })}>
            {t('message.restoreToInput')}
          </Button>
        </div>
      )}
      <div className={`flex items-center gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity duration-200 ${isUser ? 'justify-end' : ''}`}>
        {isUser && timestamp && (
          <span className="p-1.5 text-xs text-muted-foreground">{timestamp}</span>
        )}
        {isUser && !message._recoveredInput && canRollback && sessionId && onRollback && message.sources?.[0] && (
          <RollbackButton
            sessionId={sessionId}
            source={message.sources[0]}
            onRollback={onRollback}
          />
        )}
        {textForCopy && <CopyButton text={textForCopy} />}
      </div>
    </AIMessage>
  );
});
