import { createRoot } from 'react-dom/client';
import { AppRouterContext, type AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { MessageList } from '../../components/chat/MessageList';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate, type Locale } from '../../i18n';
import type { Message, StreamingBlock } from '../../types';

const params = new URLSearchParams(location.search);
const locale: Locale = params.get('locale') === 'zh' ? 'zh' : 'en';
const scenario = params.get('scenario') ?? 'history';
const sources = [
  { sessionId: 'sdk-fixture', branchId: 'branch-1', messageId: 'assistant-detail', recordId: 'record-detail' },
  { sessionId: 'sdk-fixture', branchId: 'branch-1', messageId: 'assistant-final', recordId: 'record-final' },
];
const completed: Message = {
  id: 'assistant-display', session_id: 'app-fixture', role: 'assistant',
  created_at: '2026-12-01T03:00:00.000Z',
  content: JSON.stringify([
    { type: 'warning', content: 'Historical process detail' },
    { type: 'text', text: 'Final assistant answer' },
  ]),
  sources,
  feedback: params.get('feedback') === 'positive' ? 'positive' : null,
};
const temporary: Message = {
  ...completed, id: 'temporary-display', sources: undefined,
};
const liveBlocks: StreamingBlock[] = [
  { id: 'live-answer', type: 'text', content: 'Live assistant answer', isStreaming: true },
];
const noop = () => {};
const router: AppRouterInstance = {
  back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop,
  bfcacheId: 'fixture',
};

createRoot(document.getElementById('root')!).render(
  <AppRouterContext.Provider value={router}>
    <I18nContext.Provider value={{ locale, setLocale: noop, t: (key, values) => translate(locale, key, values) }}>
      <main style={{ display: 'flex', width: 840, height: 600 }}>
        <MessageList
          sessionId="app-fixture"
          messages={scenario === 'streaming' ? [] : [scenario === 'temporary' ? temporary : completed]}
          streamingBlocks={scenario === 'streaming' ? liveBlocks : []}
          isStreaming={scenario === 'streaming'}
          onRollback={noop}
        />
      </main>
    </I18nContext.Provider>
  </AppRouterContext.Provider>,
);
