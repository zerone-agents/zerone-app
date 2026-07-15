'use client';

import { useState, useRef, useEffect, useMemo } from 'react';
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

function ScrollOnStream({ isStreaming, messageCount, skipNextAutoScrollRef }: { isStreaming: boolean; messageCount: number; skipNextAutoScrollRef: React.MutableRefObject<boolean> }) {
  const { scrollToBottom } = useStickToBottomContext();
  const wasStreaming = useRef(isStreaming);
  const prevCount = useRef(messageCount);

  useEffect(() => {
    if (messageCount > prevCount.current) {
      if (!skipNextAutoScrollRef.current) {
        scrollToBottom();
      }
      skipNextAutoScrollRef.current = false;
    }
    prevCount.current = messageCount;
  }, [messageCount, skipNextAutoScrollRef, scrollToBottom]);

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
  isWebSocketReconnecting?: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  sessionId?: string;
  onRollback: (keepUpToRowid: number) => void;
  streamSnapshot?: SessionStreamSnapshot | null;
}

export function MessageList({
  messages,
  streamingBlocks = [],
  isStreaming,
  isWebSocketReconnecting,
  hasMore,
  loadingMore,
  onLoadMore,
  sessionId,
  onRollback,
  streamSnapshot,
}: MessageListProps) {
  const { t } = useTranslation();
  const anchorIdRef = useRef<string | null>(null);
  const skipNextAutoScrollRef = useRef(false);
  const prevMessageCountRef = useRef(messages.length);
  const [initialScrollBehavior] = useState<"instant" | "smooth">(() => "instant");
  const [feedbackMap, setFeedbackMap] = useState<Record<string, 'positive' | 'negative' | null>>({});

  const hasStreamSnapshot = streamingBlocks.length > 0;

  const renderedMessages = useMemo(() => {
    const visible = messages.filter(m => !m.hidden);
    let lastAssistantIndex = -1;
    for (let i = visible.length - 1; i >= 0; i--) {
      if (visible[i].role === 'assistant') { lastAssistantIndex = i; break; }
    }
    return visible.map((message, index) => {
      const isLast = index === visible.length - 1;
      const isLastAssistant = index === lastAssistantIndex && message.role === 'assistant' && !isStreaming;

      if (message.role === 'assistant') {
        if (isLast && (isStreaming || hasStreamSnapshot)) return null;

        return (
          <div key={message.id} id={`msg-${message.id}`} className="group">
            <StreamingMessage
              content={message.content}
              isStreaming={false}
              completedAt={message.created_at}
              messageId={message.id}
              rowid={message._rowid}
              sessionId={sessionId}
              feedback={feedbackMap[message.id] ?? message.feedback ?? null}
              onFeedbackChange={(fb) => setFeedbackMap(prev => ({ ...prev, [message.id]: fb }))}
              alwaysShowActions={isLastAssistant}
            />
          </div>
        );
      }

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
    });
  },
    [messages, isStreaming, hasStreamSnapshot, feedbackMap, sessionId, onRollback],
  );

  const handleLoadMore = () => {
    if (messages.length > 0) {
      anchorIdRef.current = messages[0].id;
    }
    skipNextAutoScrollRef.current = true;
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
      <ScrollOnStream isStreaming={isStreaming} messageCount={messages.length} skipNextAutoScrollRef={skipNextAutoScrollRef} />
      <ConversationContent className="mx-auto max-w-[840px] w-full px-8 py-6 gap-3">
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
        {renderedMessages}

        {(isStreaming || streamingBlocks.length > 0) && (
          <StreamingMessage
            streamingBlocks={streamingBlocks}
            isStreaming={isStreaming}
            isWebSocketReconnecting={isWebSocketReconnecting}
            completedAt={streamSnapshot?.completedAt ? new Date(streamSnapshot.completedAt).toISOString() : undefined}
          />
        )}
      </ConversationContent>
      <ConversationScrollButton />
    </Conversation>
  );
}
