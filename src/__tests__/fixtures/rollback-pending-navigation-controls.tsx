import type { ComponentProps } from 'react';
import type { MessageList as ActualMessageList } from '../../components/chat/MessageList';
import type { MessageInput as ActualMessageInput } from '../../components/chat/MessageInput';
import { parseMessageContent } from '../../types';

/** Keep ChatView's real rollback handler and send hook; replace only their UI controls. */
export function MessageList({ messages, sessionId, onRollback }: ComponentProps<typeof ActualMessageList>) {
  return <section data-testid={`chat-${sessionId}`}>
    <button onClick={async () => {
      const response = await fetch(`/api/chat/sessions/${sessionId}/rollback`, { method: 'POST' });
      if (response.ok) await onRollback();
    }}>Rollback last turn</button>
    {messages.map(message => <div key={message.id} data-testid="message" data-role={message.role}>
      {parseMessageContent(message.content).map(block => block.type === 'text' ? block.text : '').join('')}
    </div>)}
  </section>;
}

export function MessageInput({ onSend }: ComponentProps<typeof ActualMessageInput>) {
  return <button onClick={() => void onSend('你好')}>Send hello</button>;
}
