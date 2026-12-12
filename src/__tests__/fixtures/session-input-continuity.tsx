import { Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ChatSessionPage from '../../app/chat/[id]/page';
import ChatLayout from '../../app/chat/layout';
import { PanelContext, type PanelContextValue } from '../../hooks/usePanel';
import { rightWorkspace } from './right-workspace-controller';
import { I18nContext } from '../../components/layout/I18nProvider';
import { LastConversationConfigProvider } from '../../hooks/useLastConversationConfig';
import { translate } from '../../i18n';
import { getSessionCache } from '../../lib/session-cache';
import { TooltipProvider } from '../../components/ui/tooltip';

const noop = () => {};
const panel: PanelContextValue = {
  rightWorkspace,
  chatListOpen: false, setChatListOpen: noop, fileTreeOpen: false, setFileTreeOpen: noop,
  previewOpen: false, setPreviewOpen: noop,
  workingDirectory: '', setWorkingDirectory: noop, workspaceDirectory: '', setWorkspaceDirectory: noop,
  sessionId: '', setSessionId: noop, sessionTitle: '', setSessionTitle: noop,
  streamingSessionId: '', setStreamingSessionId: noop, pendingApprovalSessionId: '', setPendingApprovalSessionId: noop,
  previewFile: null, previewMode: 'file', previewRevision: null, setPreviewFile: () => true,
  setPreviewDiscardGuard: noop, confirmPreviewNavigation: () => true, isUserBound: false, setIsUserBound: noop,
  maxPreviewWidth: 600, setMaxPreviewWidth: noop, fileTreeOverlayVisible: false, setFileTreeOverlayVisible: noop,
  fileTreeOverlayLocked: false, setFileTreeOverlayLocked: noop, resolveBaseDir: () => undefined,
};
const i18n = { locale: 'en' as const, setLocale: noop, t: (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) => translate('en', key, params) };
const params = { A: Promise.resolve({ id: 'A' }), B: Promise.resolve({ id: 'B' }) };
Reflect.set(window, 'fixtureCache', getSessionCache);
function App() {
  const [sessionId, setSessionId] = useState<'A' | 'B'>('A');
  const [panelSessionId, setPanelSessionId] = useState('');
  const [sessionTitle, setSessionTitle] = useState('');
  const [workingDirectory, setWorkingDirectory] = useState('');
  const [workspaceDirectory, setWorkspaceDirectory] = useState('');
  const sessionPanel = { ...panel, sessionId: panelSessionId, setSessionId: setPanelSessionId,
    sessionTitle, setSessionTitle, workingDirectory, setWorkingDirectory,
    workspaceDirectory, setWorkspaceDirectory };
  Reflect.set(window, 'fixtureSessionId', sessionId);
  return <I18nContext.Provider value={i18n}><LastConversationConfigProvider><PanelContext.Provider value={sessionPanel}><TooltipProvider>
    <div className="flex h-full flex-col">
      <nav className="flex h-10 shrink-0 gap-4"><button onClick={() => setSessionId('A')}>Open A</button><button onClick={() => setSessionId('B')}>Open B</button></nav>
      <main className="min-h-0 flex-1"><ChatLayout>
        <Suspense fallback={<p>Loading fixture</p>}><ChatSessionPage key={sessionId} params={params[sessionId]} /></Suspense>
      </ChatLayout></main>
    </div>
  </TooltipProvider></PanelContext.Provider></LastConversationConfigProvider></I18nContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<App />);
