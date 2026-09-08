import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MessageList } from '../../components/chat/MessageList';
import { I18nProvider } from '../../components/layout/I18nProvider';
import type { Message } from '../../types';

const messages: Message[] = Array.from({ length: 200 }, (_, index) => ({
  id: `history-${index}`, session_id: 'fixture', role: index % 2 ? 'assistant' : 'user',
  content: `Message ${index}: complete searchable content.\n\n${'Paragraph for measured message layout. '.repeat(15)}`,
  created_at: '2026-09-08T00:00:00.000Z',
}));
function Fixture() {
  const [target, setTarget] = useState<string | null>(null);
  return <I18nProvider>
    <button onClick={() => setTarget('history-11')}>Find earlier message</button>
    <div style={{ display: 'flex', flexDirection: 'column', height: 600, width: 840 }}>
      <MessageList messages={messages} streamingBlocks={[]} isStreaming={false} onRollback={() => {}}
        searchQuery={target ? 'searchable' : ''} searchMatchIds={target ? new Set([target]) : undefined} activeSearchMessageId={target} />
    </div>
  </I18nProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
