import { Suspense, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ChatSessionPage from '../../app/chat/[id]/page';
import ChatLayout from '../../app/chat/layout';
import { PanelContext, type PanelContextValue } from '../../hooks/usePanel';
import { rightWorkspace } from './right-workspace-controller';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate } from '../../i18n';
import { TooltipProvider } from '../../components/ui/tooltip';

const noop = () => {};
const defaults: PanelContextValue = {
  rightWorkspace,
  chatListOpen: false, setChatListOpen: noop, fileTreeOpen: true, setFileTreeOpen: noop,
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
const params = { A: Promise.resolve({ id: 'A' }), B: Promise.resolve({ id: 'B' }), C: Promise.resolve({ id: 'C' }) };

function App() {
  const [route, setRoute] = useState<'A' | 'B' | 'C'>('A');
  const [workingDirectory, setWorkingDirectory] = useState('');
  const [workspaceDirectory, setWorkspaceDirectory] = useState('');
  const [sessionId, setSessionId] = useState('');
  const panel = useMemo(() => ({ ...defaults, workingDirectory, setWorkingDirectory,
    workspaceDirectory, setWorkspaceDirectory, sessionId, setSessionId }), [workingDirectory, workspaceDirectory, sessionId]);
  Reflect.set(window, 'fixtureSelectedSegment', route);
  return <I18nContext.Provider value={i18n}><PanelContext.Provider value={panel}><TooltipProvider>
    <nav>{(['A', 'B', 'C'] as const).map(id => <button key={id} onClick={() => setRoute(id)}>Open {id}</button>)}</nav>
    <ChatLayout><Suspense fallback={<p>Loading route</p>}>
      {/* Dynamic route segments mount distinct pages; only the parent context survives. */}
      <ChatSessionPage key={route} params={params[route]} />
    </Suspense></ChatLayout>
  </TooltipProvider></PanelContext.Provider></I18nContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<App />);
