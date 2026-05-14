import { useCallback, useEffect, useRef } from 'react';
import type { FileAttachment, Message, AgentStreamOptions } from '@/types';
import {
  startStream,
  clearSnapshot,
} from '@/lib/stream-session-manager';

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
  remoteAgentConfig?: AgentStreamOptions['remoteAgentConfig'];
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
  remoteAgentConfig,
}: UseChatSendMessageOptions) {
  const sendMessageRef = useRef<(content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string) => Promise<void>>(undefined);
  const initMetaRef = useRef<{ tools?: unknown; slash_commands?: unknown; skills?: unknown } | null>(null);

  const sendMessage = useCallback(
    async (content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string) => {
      if (isStreaming) return;

      clearSnapshot(sessionId);

      const displayUserContent = displayOverride || content;
      let displayContent = displayUserContent;
      if (files && files.length > 0) {
        const fileMeta = files.map(f => ({
          id: f.id,
          name: f.name,
          type: f.type,
          size: f.size,
          ...(f.type.startsWith('image/') ? { data: f.data } : {}),
        }));
        displayContent = `<!--files:${JSON.stringify(fileMeta)}-->${displayUserContent}`;
      }

      const userMessage: Message = {
        id: 'temp-' + Date.now(),
        session_id: sessionId,
        role: 'user',
        content: displayContent,
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMessage]);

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
        displayOverride,
        remoteAgentConfig,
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
    [sessionId, isStreaming, mode, currentModel, currentProviderId, selectedEffort, handleModeChange, setMessages, pendingImageNoticesRef, remoteAgentConfig]
  );

  useEffect(() => {
    sendMessageRef.current = sendMessage;
  }, [sendMessage]);

  return { sendMessage, sendMessageRef, initMetaRef };
}
