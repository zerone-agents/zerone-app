import { Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ChatSessionPage from '../../app/chat/[id]/page';
import { PanelContext, type PanelContextValue } from '../../hooks/usePanel';
import { rightWorkspace } from './right-workspace-controller';
import { I18nContext } from '../../components/layout/I18nProvider';
import { LastConversationConfigProvider } from '../../hooks/useLastConversationConfig';
import { translate } from '../../i18n';
import { getSessionCache } from '../../lib/session-cache';
import { reconcileGenerationCache } from '../../lib/live-stream/reconcile-cache';
import type { PersistedProof } from '../../lib/live-stream/protocol';
import { notifySessionReconciled } from '../../lib/session-stream-store';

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
Reflect.set(window, 'fixtureReconcile', async (proof: PersistedProof = { sessionId: 'A', generationId: 'generation-A', commitToken: 'commit-A', committedThroughSeq: 2 }) => {
  await reconcileGenerationCache(proof, new AbortController().signal);
  notifySessionReconciled(proof);
});
function App() {
  const [sessionId, setSessionId] = useState<'A' | 'B'>('A');
  return <I18nContext.Provider value={i18n}><LastConversationConfigProvider><PanelContext.Provider value={panel}>
    <nav><button onClick={() => setSessionId('A')}>Open A</button><button onClick={() => setSessionId('B')}>Open B</button></nav>
    <Suspense fallback={<p>Loading fixture</p>}><ChatSessionPage key={sessionId} params={params[sessionId]} /></Suspense>
  </PanelContext.Provider></LastConversationConfigProvider></I18nContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<App />);
