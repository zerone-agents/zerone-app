'use client';

import { useState, useRef, useEffect } from 'react';
import Image from 'next/image';
import { useTranslation } from '@/hooks/useTranslation';
import { useStickToBottomContext } from 'use-stick-to-bottom';
import { Button } from '@/components/ui/button';
import type { Message, StreamingBlock, SessionStreamSnapshot } from '@/types';
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation';
import { MessageItem } from './MessageItem';
import { StreamingMessage } from './StreamingMessage';
import { parsedToStreamingBlocks } from './message-parsers';

function ScrollOnStream({ isStreaming, messageCount }: { isStreaming: boolean; messageCount: number }) {
  const { scrollToBottom } = useStickToBottomContext();
  const wasStreaming = useRef(false);
  const prevCount = useRef(messageCount);

  useEffect(() => {
    if (messageCount > prevCount.current) {
      scrollToBottom();
    }
    prevCount.current = messageCount;
  }, [messageCount, scrollToBottom]);

  useEffect(() => {
    if (isStreaming && !wasStreaming.current) {
      scrollToBottom();
    }
    wasStreaming.current = isStreaming;
  }, [isStreaming, scrollToBottom]);

  return null;
}

interface MessageListProps {
  messages: Message[];
  streamingBlocks: StreamingBlock[];
  isStreaming: boolean;
  statusText?: string;
  onForceStop?: () => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  sessionId?: string;
  onRollback: (keepUpToRowid: number) => void;
  onRegenerate?: () => void;
  streamSnapshot?: SessionStreamSnapshot | null;
}

export function MessageList({
  messages,
  streamingBlocks = [],
  isStreaming,
  statusText,
  onForceStop,
  hasMore,
  loadingMore,
  onLoadMore,
  sessionId,
  onRollback,
  onRegenerate,
  streamSnapshot,
}: MessageListProps) {
  const { t } = useTranslation();
  const anchorIdRef = useRef<string | null>(null);
  const prevMessageCountRef = useRef(messages.length);
  const [initialScrollBehavior] = useState<"instant" | "smooth">(() => "instant");

  const handleLoadMore = () => {
    if (messages.length > 0) {
      anchorIdRef.current = messages[0].id;
    }
    onLoadMore?.();
  };

  useEffect(() => {
    if (anchorIdRef.current && messages.length > prevMessageCountRef.current) {
      const el = document.getElementById(`msg-${anchorIdRef.current}`);
      if (el) {
        el.scrollIntoView({ block: 'start' });
      }
      anchorIdRef.current = null;
    }
    prevMessageCountRef.current = messages.length;
  }, [messages]);

  if (messages.length === 0 && !isStreaming && streamingBlocks.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-8">
        {/* lint-allow-raw-color: static brand logo */}
        <Image src="/yi-one.png" alt="Yi-One" width={64} height={64} className="h-16 w-16" priority />
        <h1 className="mt-4 text-lg font-semibold">{t('chat.empty.welcome')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('chat.empty.subtitle')}</p>
      </div>
    );
  }

  return (
    <Conversation initial={initialScrollBehavior}>
      <ScrollOnStream isStreaming={isStreaming} messageCount={messages.length} />
      <ConversationContent className="mx-auto max-w-3xl w-full px-8 py-6 gap-6">
        {hasMore && (
          <div className="flex justify-center">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleLoadMore}
              disabled={loadingMore}
              className="text-muted-foreground hover:text-foreground"
            >
              {loadingMore ? t('messageList.loading') : t('messageList.loadEarlier')}
            </Button>
          </div>
        )}
        {messages.filter(m => !m.hidden).map((message) => {
          if (message.role === 'assistant') return null;
          
          return (
            <div key={message.id} id={`msg-${message.id}`} className="group">
              <MessageItem
                message={message}
                sessionId={sessionId}
                onRollback={onRollback}
                canRollback={message.role === 'user' && !!message._rowid && !isStreaming}
              />
            </div>
          );
        })}

        {messages
          .filter(m => !m.hidden && m.role === 'assistant')
          .map((message, index, arr) => {
            const isLastAssistant = index === arr.length - 1;
            const blocks = parsedToStreamingBlocks(message.content);
            const hasStreamSnapshot = (streamSnapshot?.streamingBlocks?.length ?? 0) > 0;
            
            if (isLastAssistant && (isStreaming || hasStreamSnapshot)) return null;
            
            return (
              <div key={message.id} id={`msg-${message.id}`} className="group">
                <StreamingMessage
                  streamingBlocks={blocks}
                  isStreaming={false}
                  completedAt={message.created_at}
                  messageId={message.id}
                  rowid={message._rowid}
                  canRollback={!!message._rowid}
                  canRegenerate={!!message._rowid}
                  sessionId={sessionId}
                  onRollback={(rowid) => onRollback(rowid)}
                  onRegenerate={onRegenerate}
                />
              </div>
            );
          })}

        {(isStreaming || streamingBlocks.length > 0) && (
          <StreamingMessage
            streamingBlocks={streamingBlocks}
            isStreaming={isStreaming}
            statusText={statusText}
            onForceStop={onForceStop}
            completedAt={streamSnapshot?.completedAt ? new Date(streamSnapshot.completedAt).toISOString() : undefined}
            messageId={streamSnapshot?.completedMessageId}
            rowid={streamSnapshot?.completedRowid}
            canRollback={!!streamSnapshot?.completedRowid}
            canRegenerate={!!streamSnapshot?.completedRowid}
            sessionId={sessionId}
            onRollback={(rowid) => onRollback(rowid)}
            onRegenerate={onRegenerate}
          />
        )}
      </ConversationContent>
      <ConversationScrollButton />
    </Conversation>
  );
}
