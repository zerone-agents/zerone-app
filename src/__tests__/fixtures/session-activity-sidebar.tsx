import { createRoot } from 'react-dom/client';
import { SessionListSection } from '../../components/layout/SessionListSection';
import { I18nContext } from '../../components/layout/I18nProvider';
import { TooltipProvider } from '../../components/ui/tooltip';
import { translate } from '../../i18n';
import { acceptSessionInventory, setSessionSnapshot } from '../../lib/session-stream-store';
import { emptyStreamSnapshot } from '../../lib/live-stream/delta-reducer';
import { LastConversationConfigProvider } from '../../hooks/useLastConversationConfig';

const starts = new Map<string, number>();
Reflect.set(window, 'fixtureStartSession', (sessionId: string, startedAt: number) => {
  starts.set(sessionId, startedAt);
  acceptSessionInventory({ type: 'stream.generation-inventory', sessionId, inventoryRevision: 1, activeGeneration: {
    generationId: `generation-${sessionId}`, startedAt, state: 'running',
    headSeq: null, persistedProof: null,
  }, unreconciledGenerations: [] });
});
Reflect.set(window, 'fixtureFinishSession', (sessionId: string, completedAt: number) => {
  setSessionSnapshot(sessionId, 1, {
    ...emptyStreamSnapshot(sessionId, starts.get(sessionId)!), phase: 'completed', completedAt,
  });
});
const i18n = {
  locale: 'en' as const, setLocale: () => {},
  t: (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) => translate('en', key, params),
};
createRoot(document.getElementById('root')!).render(
  <I18nContext.Provider value={i18n}><LastConversationConfigProvider><TooltipProvider>
    <aside><SessionListSection /></aside>
  </TooltipProvider></LastConversationConfigProvider></I18nContext.Provider>,
);
