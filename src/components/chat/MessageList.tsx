'use client';
import { canRollbackMessage, canShowAssistantActions } from './assistant-output-status';

import { useState, useRef, useEffect, useMemo } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { MESSAGE_PAGE_SIZE } from '@/lib/constants';
import { useStickToBottomContext } from 'use-stick-to-bottom';
import { Button } from '@/components/ui/button';
import type { Message, StreamingBlock, SessionStreamSnapshot } from '@/types';
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation';
import { MessageItem } from './MessageItem';
import type { RestoreInput } from './MessageInputParts';
import type { RollbackHandler } from '@/lib/undo-trigger';
import { ChatErrorMessage } from './ChatErrorMessage';
import { getStreamErrorContent } from '@/lib/stream-error-content';
import { StreamingMessage } from './StreamingMessage';
import { MeasuredWindow } from './MeasuredWindow';
import { useCloseWorkDetails, WorkDetailProvider } from './WorkDetailView';

function CloseWorkDetailsOnConversationChange({ isStreaming, sessionId }: { isStreaming: boolean; sessionId?: string }) {
  const closeWorkDetails = useCloseWorkDetails();
  const wasStreamingRef = useRef(isStreaming);
  const previousSessionIdRef = useRef(sessionId);

  useEffect(() => {
    if ((!wasStreamingRef.current && isStreaming) || previousSessionIdRef.current !== sessionId) {
      closeWorkDetails?.();
    }
    wasStreamingRef.current = isStreaming;
    previousSessionIdRef.current = sessionId;
  }, [closeWorkDetails, isStreaming, sessionId]);

  return null;
}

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

function FocusSearchMessage({ messageId }: { messageId?: string | null }) {
  const { stopScroll, scrollRef } = useStickToBottomContext();
  useEffect(() => {
    if (!messageId) return;
    // Search is explicit navigation, including when a windowed row changes height.
    // Release the bottom lock before scrolling so resize handling cannot reclaim it.
    stopScroll();
    scrollRef.current?.querySelector<HTMLElement>(`[id="msg-${CSS.escape(messageId)}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [messageId, stopScroll, scrollRef]);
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
  onRollback: RollbackHandler;
  onRestoreInput?: RestoreInput;
  streamSnapshot?: SessionStreamSnapshot | null;
  searchMatchIds?: Set<string>;
  activeSearchMessageId?: string | null;
  searchQuery?: string;
}

function applySearchHighlights(query: string, matchIds: Set<string>, activeMessageId?: string | null) {
  const needle = query.toLocaleLowerCase();
  const highlightedMessages: HTMLElement[] = [];

  for (const messageId of matchIds) {
    const element = document.getElementById(`msg-${messageId}`);
    if (!element || !needle) continue;
    highlightedMessages.push(element);

    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let node = walker.nextNode();
    while (node) {
      textNodes.push(node as Text);
      node = walker.nextNode();
    }

    for (const textNode of textNodes) {
      const text = textNode.data;
      const normalized = text.toLocaleLowerCase();
      let cursor = 0;
      let start = normalized.indexOf(needle);
      if (start < 0) continue;

      const fragment = document.createDocumentFragment();
      while (start >= 0) {
        fragment.append(text.slice(cursor, start));
        const mark = document.createElement('mark');
        mark.dataset.sessionSearchHighlight = messageId === activeMessageId ? 'current' : 'match';
        mark.textContent = text.slice(start, start + needle.length);
        fragment.append(mark);
        cursor = start + needle.length;
        start = normalized.indexOf(needle, cursor);
      }
      fragment.append(text.slice(cursor));
      textNode.replaceWith(fragment);
    }
  }

  return () => {
    for (const element of highlightedMessages) {
      for (const mark of element.querySelectorAll<HTMLElement>('[data-session-search-highlight]')) {
        mark.replaceWith(document.createTextNode(mark.textContent ?? ''));
      }
      element.normalize();
    }
  };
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
  onRestoreInput,
  streamSnapshot,
  searchMatchIds,
  activeSearchMessageId,
  searchQuery = '',
}: MessageListProps) {
  const { t } = useTranslation();
  const streamErrorContent = getStreamErrorContent(streamSnapshot);
  const anchorIdRef = useRef<string | null>(null);
  const skipNextAutoScrollRef = useRef(false);
  const prevMessageCountRef = useRef(messages.length);
  const [initialScrollBehavior] = useState<"instant" | "smooth">(() => "instant");
  const [feedbackMap, setFeedbackMap] = useState<Record<string, 'positive' | 'negative' | null>>({});
  const [workProcessBlocksEnabled, setWorkProcessBlocksEnabled] = useState(true);

  useEffect(() => {
    const loadWorkProcessSetting = async () => {
      try {
        const response = await fetch('/api/settings/app');
        if (!response.ok) return;
        const data = await response.json();
        setWorkProcessBlocksEnabled(data.settings?.work_process_blocks !== 'false');
      } catch {
        // Keep the default enabled state when settings are unavailable.
      }
    };
    loadWorkProcessSetting();
    window.addEventListener('app-settings-changed', loadWorkProcessSetting);
    return () => window.removeEventListener('app-settings-changed', loadWorkProcessSetting);
  }, []);

  const renderedMessages = useMemo(() => {
    const visible = messages.filter(m => !m.hidden);
    let lastAssistantIndex = -1;
    for (let i = visible.length - 1; i >= 0; i--) {
      if (visible[i].role === 'assistant') { lastAssistantIndex = i; break; }
    }
    return visible.map((message, index) => {
      const windowProps = {
        cacheKey: `${sessionId}:${message.id}`,
        pinned: index >= visible.length - MESSAGE_PAGE_SIZE
          || activeSearchMessageId === message.id,
        onMount: searchMatchIds?.has(message.id)
          ? () => applySearchHighlights(searchQuery, new Set([message.id]), activeSearchMessageId)
          : undefined,
      };
      const showAssistantActions = canShowAssistantActions(message, sessionId);
      const isLastAssistant = !isStreaming && index === lastAssistantIndex && message.role === 'assistant' && showAssistantActions;

      if (message.role === 'assistant') {
        const turnUserMessage = [...visible.slice(0, index)].reverse().find((candidate) => candidate.role === 'user');
        return (
          <MeasuredWindow
            {...windowProps}
            key={message.id}
            id={`msg-${message.id}`}
            className={searchMatchIds?.has(message.id)
              ? `group rounded-lg ${activeSearchMessageId === message.id ? 'ring-1 ring-primary/60 bg-primary/10' : 'bg-primary/5'}`
              : 'group'}
          >
            <StreamingMessage
              content={message.content}
              pinContent={searchMatchIds?.has(message.id)}
              isStreaming={false}
              workProcessBlocksEnabled={workProcessBlocksEnabled}
              startedAt={turnUserMessage?.created_at}
              completedAt={message.created_at}
              durationMs={message.durationMs}
              messageId={message.id}
              sources={message.sources}
              forkSource={message.forkSource}
              sessionId={sessionId}
              feedback={Object.hasOwn(feedbackMap, message.id) ? feedbackMap[message.id] : message.feedback ?? null}
              onFeedbackChange={(fb) => setFeedbackMap(prev => ({ ...prev, [message.id]: fb }))}
              alwaysShowActions={isLastAssistant}
              showActions={showAssistantActions}
            />
          </MeasuredWindow>
        );
      }

      return (
        <MeasuredWindow
          {...windowProps}
          key={message.id}
          id={`msg-${message.id}`}
          className={searchMatchIds?.has(message.id)
            ? `group rounded-lg ${activeSearchMessageId === message.id ? 'ring-1 ring-primary/60 bg-primary/10' : 'bg-primary/5'}`
            : 'group'}
        >
          <MessageItem
            message={message}
            sessionId={sessionId}
            onRollback={onRollback}
            onRestoreInput={isStreaming ? undefined : onRestoreInput}
            canRollback={canRollbackMessage(message, isStreaming)}
          />
        </MeasuredWindow>
      );
    });
  },
    [messages, isStreaming, feedbackMap, sessionId, onRollback, onRestoreInput, searchMatchIds, activeSearchMessageId, searchQuery, workProcessBlocksEnabled],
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

  if (messages.length === 0 && !isStreaming && streamingBlocks.length === 0 && !streamErrorContent) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-8">
        <h1 className="text-lg font-semibold">{t('chat.empty.welcome')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('chat.empty.subtitle')}</p>
      </div>
    );
  }

  return (
    <Conversation initial={initialScrollBehavior}>
      <WorkDetailProvider>
        <CloseWorkDetailsOnConversationChange isStreaming={isStreaming} sessionId={sessionId} />
        <FocusSearchMessage messageId={activeSearchMessageId} />
        <ScrollOnStream isStreaming={isStreaming} messageCount={messages.length} skipNextAutoScrollRef={skipNextAutoScrollRef} />
        <ConversationContent className="mx-auto max-w-[840px] w-full px-8 pt-6 pb-10 gap-3">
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

        {(isStreaming || streamingBlocks.length > 0 || !!streamSnapshot?.finalMessageContent) && (
          <StreamingMessage
            content={!isStreaming ? streamSnapshot?.finalMessageContent ?? undefined : undefined}
            streamingBlocks={!isStreaming && streamSnapshot?.finalMessageContent ? undefined : streamingBlocks}
            isStreaming={isStreaming}
            workProcessBlocksEnabled={workProcessBlocksEnabled}
            startedAt={streamSnapshot?.startedAt}
            isWebSocketReconnecting={isWebSocketReconnecting}
            completedAt={streamSnapshot?.completedAt ? new Date(streamSnapshot.completedAt).toISOString() : undefined}
          />
        )}
        {streamErrorContent && <ChatErrorMessage content={streamErrorContent} />}
        </ConversationContent>
        <ConversationScrollButton />
      </WorkDetailProvider>
    </Conversation>
  );
}
