import { useImperativeHandle, type ComponentProps } from 'react';
import type { MessageList as ActualMessageList } from '../../components/chat/MessageList';
import type { MessageInput as ActualMessageInput } from '../../components/chat/MessageInput';
import { parseMessageContent } from '../../types';

/** Keep ChatView's real rollback handler and send hook; replace only their UI controls. */
export function MessageList({ messages, sessionId, onRollback }: ComponentProps<typeof ActualMessageList>) {
  return <section data-testid={`chat-${sessionId}`}>
    <button onClick={() => onRollback({ sessionId: 'A', branchId: 'main', messageId: 'removed-user', recordId: 'removed-user' })}>Rollback last turn</button>
    {messages.map(message => <div key={message.id} data-testid="message" data-role={message.role}>
      {parseMessageContent(message.content).map(block => block.type === 'text' ? block.text : '').join('')}
    </div>)}
  </section>;
}

export function MessageInput({ onSend, disabled, restoreInputRef }: ComponentProps<typeof ActualMessageInput>) {
  useImperativeHandle(restoreInputRef, () => ({ canRestore: () => true, restore: async () => true }));
  return <button disabled={disabled} onClick={() => void onSend('你好')}>Send hello</button>;
}
