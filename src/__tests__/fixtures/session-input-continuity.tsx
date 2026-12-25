import { Suspense, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ChatSessionPage from '../../app/chat/[id]/page';
import ChatLayout from '../../app/chat/layout';
import NewChatPage from '../../app/chat/page';
import { PanelContext, type PanelContextValue } from '../../hooks/usePanel';
import { AppRouterProvider } from '../../hooks/useAppRouter';
import type { AppRouter } from '../../lib/workspace-navigation/router-facade';
import { rightWorkspace } from './right-workspace-controller';
import { I18nContext } from '../../components/layout/I18nProvider';
import { LastConversationConfigProvider } from '../../hooks/useLastConversationConfig';
import { translate } from '../../i18n';
import { enqueueMessage } from '../../lib/message-queue';
import { getSessionCache } from '../../lib/session-cache';
import { TooltipProvider } from '../../components/ui/tooltip';
import { Toaster } from '../../components/ui/toast';
import { SessionListItem } from '../../components/layout/SessionListItem';
import type { ChatSession } from '../../types';

const noop = () => {};
const panel: PanelContextValue = {
  rightWorkspace,
  chatListOpen: false, setChatListOpen: noop,
  workingDirectory: '', setWorkingDirectory: noop, workspaceDirectory: '', setWorkspaceDirectory: noop,
  sessionId: '', setSessionId: noop, sessionTitle: '', setSessionTitle: noop,
  streamingSessionId: '', setStreamingSessionId: noop, pendingApprovalSessionId: '', setPendingApprovalSessionId: noop,
  isUserBound: false, setIsUserBound: noop,
  resolveBaseDir: () => undefined,
};
const i18n = { locale: 'en' as const, setLocale: noop, t: (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) => translate('en', key, params) };
const params = { A: Promise.resolve({ id: 'A' }), B: Promise.resolve({ id: 'B' }) };
const session = (id: 'A' | 'B'): ChatSession => ({
  id, title: `Session ${id}`, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  model: 'model', model_selection_id: 'model', system_prompt: '', working_directory: '/repo', sdk_session_id: `sdk-${id}`,
  project_name: 'repo', status: 'active', provider_name: 'provider', provider_id: 'provider', sdk_cwd: '/repo',
  runtime_status: 'idle', runtime_updated_at: '', runtime_error: '', workspace_directory: `/workspaces/${id}`, is_user_bound: true,
});
Reflect.set(window, 'fixtureCache', getSessionCache);
Reflect.set(window, 'fixtureEnqueue', enqueueMessage);
function App() {
  const pathname = window.location.pathname;
  const isNewChat = pathname === '/chat';
  const [sessionId, setSessionId] = useState<'A' | 'B'>(pathname.endsWith('/B') ? 'B' : 'A');
  const openSession = (id: 'A' | 'B') => {
    setSessionId(id);
    window.history.pushState({}, '', `/chat/${id}`);
  };
  const [panelSessionId, setPanelSessionId] = useState('');
  const [sessionTitle, setSessionTitle] = useState('');
  const [workingDirectory, setWorkingDirectory] = useState('');
  const [workspaceDirectory, setWorkspaceDirectory] = useState('');
  // This fixture verifies composer readiness, not Next's asynchronous route commit.
  // Keep the router stub synchronous so each test controls exactly when the next session is ready.
  const router = useMemo<AppRouter>(() => ({
    push: (href) => {
      setSessionId(href.endsWith('/B') ? 'B' : 'A');
      window.history.pushState({}, '', href);
      return true;
    },
    replace: (href) => {
      const replacements = Reflect.get(window, 'fixtureReplacements') ?? [];
      Reflect.set(window, 'fixtureReplacements', [...replacements, href]);
      window.history.replaceState({}, '', href);
      return true;
    },
    back: noop, forward: noop, refresh: noop, prefetch: noop, confirm: () => null,
  }), []);
  const sessionPanel = { ...panel, sessionId: panelSessionId, setSessionId: setPanelSessionId,
    sessionTitle, setSessionTitle, workingDirectory, setWorkingDirectory,
    workspaceDirectory, setWorkspaceDirectory };
  return <AppRouterProvider router={router}><I18nContext.Provider value={i18n}><LastConversationConfigProvider><PanelContext.Provider value={sessionPanel}><TooltipProvider>
    <Toaster />
    <div className="flex h-full flex-col">
      <nav className="flex h-10 shrink-0 items-center gap-4">
        {isNewChat && <input data-testid="focus-sentinel" aria-label="Focus sentinel" className="h-6 w-24" />}
        {!isNewChat && (<>
          <button onClick={() => openSession('A')}>Open A</button>
          <button onClick={() => openSession('B')}>Open B</button>
          <SessionListItem session={session('B')} isActive={sessionId === 'B'} isArchiving={false} isSessionStreaming={false}
            needsApproval={false} hasCompletedResponse={false} formatRelativeTime={() => ''} t={i18n.t}
            onArchive={noop} onTogglePin={noop} />
        </>)}
      </nav>
      <main className="min-h-0 flex-1"><ChatLayout>
        {isNewChat
          ? <Suspense fallback={<p>Loading fixture</p>}><NewChatPage /></Suspense>
          : <Suspense fallback={<p>Loading fixture</p>}><ChatSessionPage key={sessionId} params={params[sessionId]} /></Suspense>}
      </ChatLayout></main>
    </div>
  </TooltipProvider></PanelContext.Provider></LastConversationConfigProvider></I18nContext.Provider></AppRouterProvider>;
}
createRoot(document.getElementById('root')!).render(<App />);
