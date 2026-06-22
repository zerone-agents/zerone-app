import { useCallback, useEffect, useRef } from 'react';
import type { FileAttachment, Message, MessageContentBlock } from '@/types';
import {
  startStream,
  clearSnapshot,
} from '@/lib/stream-session-manager';
import { appendCachedMessages } from '@/lib/session-cache';

interface UseChatSendMessageOptions {
  sessionId: string;
  mode: string;
  currentModel: string;
  currentProviderId: string;
  selectedEffort: string | undefined;
  handleModeChange: (mode: string) => void;
  isStreaming: boolean;
  pendingImageNoticesRef: React.MutableRefObject<string[]>;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
}

export function useChatSendMessage({
  sessionId,
  mode,
  currentModel,
  currentProviderId,
  selectedEffort,
  handleModeChange,
  isStreaming,
  pendingImageNoticesRef,
  setMessages,
}: UseChatSendMessageOptions) {
  const sendMessageRef = useRef<(content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string, skillName?: string) => Promise<void>>(undefined);
  const initMetaRef = useRef<{ tools?: unknown; skills?: unknown } | null>(null);

  const sendMessage = useCallback(
    async (content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string, skillName?: string) => {
      if (isStreaming) return;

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
          contentBlocks.push({ type: 'text', text: `<!--files:${JSON.stringify(fileMeta)}-->${content}` });
        } else {
          contentBlocks.push({ type: 'text', text: content });
        }
        blocksJson = JSON.stringify(contentBlocks);
      }

      const userMessage: Message = {
        id: 'temp-' + Date.now(),
        session_id: sessionId,
        role: 'user',
        content: blocksJson,
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMessage]);
      appendCachedMessages(sessionId, [userMessage]);

      const notices = pendingImageNoticesRef.current.length > 0
        ? [...pendingImageNoticesRef.current]
        : undefined;
      if (notices) pendingImageNoticesRef.current = [];

      startStream({
        sessionId,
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
    },
    [sessionId, isStreaming, mode, currentModel, currentProviderId, selectedEffort, handleModeChange, setMessages, pendingImageNoticesRef]
  );

  useEffect(() => {
    sendMessageRef.current = sendMessage;
  }, [sendMessage]);

  return { sendMessage, sendMessageRef, initMetaRef };
}
