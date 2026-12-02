import { useEffect, useRef, useState } from 'react';
import { useChatSendMessage } from '../../hooks/useChatSendMessage';
import type { Message } from '../../types';

/** Narrow view: exercise the real send hook and the page's history revalidation. */
export function ChatView({ sessionId, initialMessages = [], messagesVersion = 0 }: {
  sessionId: string;
  initialMessages?: Message[];
  messagesVersion?: number;
}) {
  const [messages, setMessages] = useState(initialMessages);
  const syncedVersion = useRef(messagesVersion);
  useEffect(() => {
    if (syncedVersion.current !== messagesVersion) {
      syncedVersion.current = messagesVersion;
      // Mirror ChatView: the page increments its version for each authoritative history read.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMessages(initialMessages);
    }
  }, [initialMessages, messagesVersion]);
  const pendingImageNoticesRef = useRef<string[]>([]);
  const { sendMessage } = useChatSendMessage({ sessionId, mode: 'code', currentModel: 'fixture',
    currentProviderId: 'fixture', selectedEffort: undefined, handleModeChange: () => {},
    pendingImageNoticesRef, messages, setMessages });
  return <section data-testid={`chat-${sessionId}`}>
    <button onClick={() => {
      // Search can replace the visible history page while the latest history stays cached.
      setMessages([{ id: `${sessionId}-older-answer`, session_id: sessionId, role: 'assistant',
        content: 'Older search result', created_at: '2026-11-30T10:00:00.000Z' }]);
    }}>Show older history</button>
    <button onClick={() => void sendMessage('你好')}>Send hello</button>
    {messages.map(message => <div key={message.id} data-testid="message" data-role={message.role}>
      {message.content.startsWith('[') ? (JSON.parse(message.content) as { text?: string }[]).map(block => block.text).join('') : message.content}
    </div>)}
  </section>;
}
