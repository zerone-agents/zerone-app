import { createRoot } from 'react-dom/client';
import { CloudSyncSection } from '../../components/settings/CloudSyncSection';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate, type Locale } from '../../i18n';
import type { SyncConfiguration, SyncSelection } from '../../lib/sync/v2/configuration';
import type { AuthState } from '../../types';

const locale: Locale = new URLSearchParams(location.search).get('locale') === 'zh' ? 'zh' : 'en';
let value: SyncConfiguration = {
  availability: 'ready', localReady: true, consentEpoch: null,
  target: { serverIdentity: 'fixture', origin: 'https://hub.example', tenantId: 'Test workspace', userId: 'Test account' },
  sync: { enabled: false, includeFuture: false, problem: null, pendingImports: 1, sessions: [], available: [
    { appSessionId: 'a', title: 'Project notes', origin: 'native' }, { appSessionId: 'b', title: 'Private draft', origin: 'imported' },
  ] },
};
const writes: SyncSelection[] = [];
let listener: ((state: AuthState) => void) | undefined;
Reflect.set(window, 'electronAPI', {
  auth: { onStateChanged: (callback: typeof listener) => { listener = callback; return () => { listener = undefined; }; } },
  sync: {
    configuration: async () => structuredClone(value),
    configure: async (selection: SyncSelection) => {
      writes.push(structuredClone(selection));
      value = { ...value, consentEpoch: '2', sync: { ...value.sync!, enabled: true, includeFuture: selection.includeFuture,
        sessions: selection.sessionIds.map(appSessionId => ({ appSessionId, selected: true, version: '1', ackVersion: null, deleted: false, status: 'pending' })) } };
      return { ok: true, configuration: structuredClone(value) };
    },
    pause: async () => { value = { ...value, consentEpoch: '3', sync: { ...value.sync!, enabled: false } }; return { ok: true }; },
    now: async () => ({ ok: true }),
  },
});
Reflect.set(window, 'cloudSyncFixture', {
  writes: () => structuredClone(writes),
  switchAccount: () => {
    value = { ...value, consentEpoch: null, target: { ...value.target!, userId: 'Other account' }, sync: { ...value.sync!, enabled: false, includeFuture: false, sessions: [] } };
    listener?.({ status: 'authenticated', user: { id: 'Other account', tenant_id: 'Test workspace', username: '', display_name: '', email: '', org_id: '', roles: [], permissions: [] } });
  },
  unsupported: () => { value = { ...value, availability: 'unsupported' }; },
});
createRoot(document.getElementById('root')!).render(
  <I18nContext.Provider value={{ locale, setLocale: () => {}, t: (key, params) => translate(locale, key, params) }}>
    <main className="mx-auto max-w-4xl p-8"><CloudSyncSection /></main>
  </I18nContext.Provider>,
);
