import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  startStream,
  clearSnapshot,
  isStreamActive,
} from '@/lib/stream-session-manager';
import { addPendingUserMessage, getSessionCache, removeCachedMessage, subscribeCachedMessageRemoval } from '@/lib/session-cache';
import { TODO_TURN_STARTED_EVENT } from '@/lib/todo-panel-state';
import { formatAttachmentMarker } from '@/lib/message-attachments';
import { pendingRollback } from '@/lib/undo-trigger';
import type { FileAttachment, Message, MessageContentBlock } from '@/types';

interface UseChatSendMessageOptions {
  sessionId: string;
  enabled?: boolean;
  mode: string;
  currentModel: string;
  currentProviderId: string;
  selectedEffort: string | undefined;
  handleModeChange: (mode: string) => void;
  pendingImageNoticesRef: React.MutableRefObject<string[]>;
  messages: Message[];
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
}

export function useChatSendMessage({
  sessionId,
  enabled = true,
  mode,
  currentModel,
  currentProviderId,
  selectedEffort,
  handleModeChange,
  pendingImageNoticesRef,
  messages,
  setMessages,
}: UseChatSendMessageOptions) {
  const sendMessageRef = useRef<(content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string, skillName?: string) => Promise<boolean>>(undefined);
  const initMetaRef = useRef<{ tools?: unknown; skills?: unknown } | null>(null);
  const enabledRef = useRef(enabled);

  useLayoutEffect(() => {
    enabledRef.current = enabled;
    // Registered widget/queue callbacks may outlive the render that created them.
    return () => { enabledRef.current = false; };
  }, [enabled]);

  useEffect(() => subscribeCachedMessageRemoval(sessionId, messageId => {
    setMessages(previous => previous.filter(message => message.id !== messageId));
  }), [sessionId, setMessages]);

  const sendMessage = useCallback(
    async (content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string, skillName?: string): Promise<boolean> => {
      if (!enabledRef.current || pendingRollback(sessionId) || isStreamActive(sessionId)) return false;

      clearSnapshot(sessionId);

      let blocksJson: string;
      if (displayOverride) {
        try {
          const parsed = JSON.parse(displayOverride);
          if (Array.isArray(parsed)) {
            blocksJson = displayOverride;
          } else {
            throw new Error('not blocks');
          }
        } catch {
          blocksJson = JSON.stringify([{ type: 'text' as const, text: displayOverride }]);
        }
      } else {
        const contentBlocks: MessageContentBlock[] = [];
        if (skillName) {
          contentBlocks.push({ type: 'skill', name: skillName });
        }
        if (files && files.length > 0) {
          const fileMeta = files.map(f => ({
            id: f.id,
            name: f.name,
            type: f.type,
            size: f.size,
            ...(f.type.startsWith('image/') ? { data: f.data } : {}),
          }));
          contentBlocks.push({ type: 'text', text: formatAttachmentMarker(fileMeta) + content });
        } else {
          contentBlocks.push({ type: 'text', text: content });
        }
        blocksJson = JSON.stringify(contentBlocks);
      }

      const userMessage: Message = {
        id: 'temp-' + crypto.randomUUID(),
        session_id: sessionId,
        role: 'user',
        content: blocksJson,
        created_at: new Date().toISOString(),
        // Search may show an older page; rollback may have removed the cache.
        // Both available views contribute identities that predate this send.
        _optimisticBaselineUserIds: [...new Set([...messages, ...(getSessionCache(sessionId)?.messages ?? [])]
          .filter(message => message.role === 'user' && !message.id.startsWith('temp-'))
          .map(message => message.id))],
      };
      const notices = pendingImageNoticesRef.current.length > 0
        ? [...pendingImageNoticesRef.current]
        : undefined;

      // Render the sender's message before the stream can emit its first status.
      // Otherwise a fast "waiting for model" snapshot briefly appears above it.
      setMessages((prev) => [...prev, userMessage]);
      // Navigation can unmount this view before POST is accepted.
      addPendingUserMessage(userMessage);

      const started = await startStream({
        sessionId,
        clientMessageId: userMessage.id,
        content,
        mode,
        model: currentModel,
        providerId: currentProviderId,
        files,
        userPromptAppend,
        pendingImageNotices: notices,
        effort: selectedEffort,
        displayOverride: blocksJson,
        onModeChanged: (sdkMode) => {
          const uiMode = sdkMode === 'plan' ? 'plan' : 'code';
          handleModeChange(uiMode);
        },
        sendMessageFn: (retryContent: string, retryFiles?: FileAttachment[]) => {
          sendMessageRef.current?.(retryContent, retryFiles);
        },
        onInitMeta: (meta) => {
          initMetaRef.current = meta;
          console.log('[ChatView] SDK init meta received:', meta);
        },
        onSkillsUpdated: (data) => {
          if (initMetaRef.current && data.skills) {
            initMetaRef.current = {
              ...initMetaRef.current,
              skills: data.skills,
            };
            console.log('[ChatView] SDK skills updated:', data);
          }
        },
      });
      if (!started) {
        removeCachedMessage(sessionId, userMessage.id);
        setMessages((prev) => prev.filter((message) => message.id !== userMessage.id));
        return false;
      }

      window.dispatchEvent(new CustomEvent(TODO_TURN_STARTED_EVENT, {
        detail: { sessionId },
      }));
      if (notices) pendingImageNoticesRef.current = [];
      return true;
    },
    [sessionId, mode, currentModel, currentProviderId, selectedEffort, handleModeChange, setMessages, pendingImageNoticesRef, messages]
  );

  useEffect(() => {
    sendMessageRef.current = sendMessage;
  }, [sendMessage]);

  return { sendMessage, sendMessageRef, initMetaRef };
}
