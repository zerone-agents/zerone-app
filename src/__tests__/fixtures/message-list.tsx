import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MessageList } from '../../components/chat/MessageList';
import { SessionTodoCapsule } from '../../components/chat/SessionTodoCapsule';
import { I18nProvider } from '../../components/layout/I18nProvider';
import type { Message, SessionStreamSnapshot, StreamingBlock } from '../../types';

const messages: Message[] = Array.from({ length: 200 }, (_, index) => ({
  id: `history-${index}`, session_id: 'fixture', role: index % 2 ? 'assistant' : 'user',
  content: `Message ${index}: complete searchable content.\n\n${'Paragraph for measured message layout. '.repeat(15)}`,
  created_at: '2026-09-08T00:00:00.000Z',
}));
const nextMessages: Message[] = Array.from({ length: 20 }, (_, index) => ({
  id: `next-history-${index}`, session_id: 'next-fixture', role: index % 2 ? 'assistant' : 'user',
  content: index < 28
    ? `Next session message ${index}\n\n${'Expanded cached message content. '.repeat(120)}`
    : `Next session message ${index}`,
  created_at: '2026-09-09T00:00:00.000Z',
}));
const recentlyCompletedMessages: Message[] = Array.from({ length: 22 }, (_, index) => ({
  id: `completed-history-${index}`,
  session_id: 'completed-fixture',
  role: index % 2 ? 'assistant' : 'user',
  content: `Recently completed message ${index}\n\n${'Cached completed content. '.repeat(40)}`,
  created_at: '2026-09-09T00:00:00.000Z',
}));
const activeStreamingBlocks: StreamingBlock[] = [
  {
    id: 'active-reasoning',
    type: 'reasoning',
    content: 'Active working details',
    isStreaming: false,
  },
  {
    id: 'active-tool',
    type: 'tool_use',
    toolId: 'active-tool-call',
    toolName: 'Read',
    content: '{}',
    isStreaming: false,
  },
  {
    id: 'active-tool-result',
    type: 'tool_result',
    toolId: 'active-tool-call',
    content: 'Read complete',
    isStreaming: false,
  },
  {
    id: 'active-stream-text',
    type: 'text',
    content: 'Active streaming response',
    isStreaming: true,
  },
];
declare global {
  interface Window {
    messageListFixture: {
      switchSession: (sessionId: string) => void;
      completeStream: () => void;
    };
  }
}
function Fixture() {
  const [target, setTarget] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState('fixture');
  const [visibleMessages, setVisibleMessages] = useState(messages);
  const [streamingComplete, setStreamingComplete] = useState(false);
  const completedStreamSnapshot: SessionStreamSnapshot | null = sessionId === 'next-fixture' && streamingComplete
    ? {
        sessionId,
        phase: 'completed',
        streamingContent: '',
        streamingReasoning: '',
        streamingBlocks: [],
        toolUses: [],
        toolResults: [],
        streamingToolOutput: '',
        statusText: undefined,
        pendingPermission: null,
        permissionResolved: null,
        startedAt: 1,
        completedAt: 2,
        error: null,
        errorCode: null,
        errorParams: null,
        finalMessageContent: '[{"type":"text","text":"Completed static response"}]',
        pendingQuestions: [],
      }
    : null;
  const showTodoShiftFixture = window.location.pathname === '/todo-shift';
  useEffect(() => {
    const timer = window.setTimeout(
      () => setVisibleMessages(
        sessionId === 'next-fixture'
          ? nextMessages
          : sessionId === 'completed-fixture'
            ? recentlyCompletedMessages
            : messages,
      ),
      0,
    );
    return () => window.clearTimeout(timer);
  }, [sessionId]);
  useEffect(() => {
    window.messageListFixture = {
      switchSession: (nextSessionId) => flushSync(() => setSessionId(nextSessionId)),
      completeStream: () => flushSync(() => setStreamingComplete(true)),
    };
  }, []);
  return <I18nProvider>
    <button onClick={() => setTarget('history-11')}>Find earlier message</button>
    <button onClick={() => setSessionId('next-fixture')}>Switch session</button>
    <button onClick={() => setSessionId('completed-fixture')}>Switch completed session</button>
    <button onClick={() => setSessionId('fixture')}>Return session</button>
    <div style={{ display: 'flex', flexDirection: 'column', height: 600, width: 840 }}>
      <div className="flex min-h-0 flex-1">
        <MessageList key={sessionId} sessionId={sessionId} messages={visibleMessages}
          streamingBlocks={sessionId === 'next-fixture' && !streamingComplete ? activeStreamingBlocks : []}
          isStreaming={sessionId === 'next-fixture' && !streamingComplete} onRollback={() => {}}
          streamSnapshot={completedStreamSnapshot}
          searchQuery={target ? 'searchable' : ''} searchMatchIds={target ? new Set([target]) : undefined} activeSearchMessageId={target} />
      </div>
      {showTodoShiftFixture && <SessionTodoCapsule key={sessionId} sessionId={sessionId} />}
    </div>
  </I18nProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
