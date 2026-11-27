'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SettingsCard } from '@/components/patterns/SettingsCard';
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';
import type { SyncConfiguration } from '@/lib/sync/v2/configuration';
import type { SyncSessionStatus } from '@/lib/sync/v2/bindings';

const statuses: Record<SyncSessionStatus, TranslationKey> = {
  synced: 'cloudSync.synced', paused: 'cloudSync.paused', pending: 'cloudSync.pending',
  'delete-pending': 'cloudSync.deletePending', conflict: 'cloudSync.conflict', blocked: 'cloudSync.blocked',
};
const availability: Record<SyncConfiguration['availability'], TranslationKey> = {
  ready: 'cloudSync.ready', 'signed-out': 'cloudSync.signedOut', unsupported: 'cloudSync.unsupported', unavailable: 'cloudSync.unavailable',
};

export function CloudSyncSection() {
  const { t } = useTranslation();
  const [configuration, setConfiguration] = useState<SyncConfiguration | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [includeFuture, setIncludeFuture] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [desktop, setDesktop] = useState(true);
  const [error, setError] = useState<TranslationKey | null>(null);
  const requestId = useRef(0);
  const current = useRef<SyncConfiguration | null>(null);
  const invalidateRequests = useCallback(() => { requestId.current++; }, []);
  const apply = useCallback((value: SyncConfiguration) => {
    current.current = value;
    setConfiguration(value);
    setSelected(new Set(value.sync?.sessions.filter(session => session.selected && !session.deleted).map(session => session.appSessionId)));
    setIncludeFuture(value.sync?.includeFuture ?? false);
  }, []);
  const load = useCallback(async () => {
    const request = ++requestId.current;
    const api = window.electronAPI?.sync;
    if (!api?.configuration) { setDesktop(false); setLoading(false); return; }
    setLoading(true); setError(null);
    try {
      const value = await api.configuration();
      if (request === requestId.current) apply(value);
    } catch { if (request === requestId.current) setError('cloudSync.failed'); }
    finally { if (request === requestId.current) setLoading(false); }
  }, [apply]);
  useEffect(() => {
    void load();
    const unsubscribe = window.electronAPI?.auth?.onStateChanged(state => {
      if (state.status === 'checking' || state.status === 'unavailable') return;
      if (state.status === 'authenticated' && current.current?.target?.userId === state.user.id && current.current.target.tenantId === state.user.tenant_id) return;
      current.current = null; setConfiguration(null); void load();
    });
    return () => { invalidateRequests(); unsubscribe?.(); };
  }, [load, invalidateRequests]);

  async function save() {
    const api = window.electronAPI?.sync;
    if (!api || !configuration?.target) return;
    const request = requestId.current;
    setBusy(true); setError(null);
    try {
      const result = await api.configure({ target: configuration.target, consentEpoch: configuration.consentEpoch, sessionIds: [...selected], includeFuture });
      if (request !== requestId.current) return;
      if (!result.ok || !result.configuration) {
        setError(result.error === 'sync_account_changed' || result.error === 'sync_consent_changed' ? 'cloudSync.changed' : 'cloudSync.failed');
        return;
      }
      apply(result.configuration);
    } catch { setError('cloudSync.failed'); }
    finally { setBusy(false); }
  }
  async function action(kind: 'pause' | 'now') {
    const api = window.electronAPI?.sync;
    if (!api || !configuration?.target) return;
    setBusy(true); setError(null);
    try {
      const result = kind === 'pause' ? await api.pause(configuration.target) : await api.now();
      if (!result.ok) { setError('cloudSync.failed'); return; }
      await load();
    } catch { setError('cloudSync.failed'); }
    finally { setBusy(false); }
  }
  const canSave = !busy && !loading && configuration?.availability === 'ready' && configuration.localReady && !!configuration.target;
  const states = new Map(configuration?.sync?.sessions.map(session => [session.appSessionId, session.status]));
  const deletes = configuration?.sync?.sessions.filter(session => session.deleted && session.ackVersion !== session.version).length ?? 0;
  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h2 className="text-lg font-semibold">{t('cloudSync.title')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('cloudSync.description')}</p>
      </div>
      {!desktop && <p role="status">{t('cloudSync.desktopOnly')}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
      {desktop && <div className="flex items-center justify-between gap-3">
        <p role="status" className="text-sm">{loading ? t('common.loading') : configuration ? t(availability[configuration.availability]) : t('cloudSync.unavailable')}</p>
        <Button variant="outline" onClick={() => void load()} disabled={busy || loading}>{t('cloudSync.refresh')}</Button>
      </div>}
      {configuration && <>
        {!configuration.localReady && <p className="text-sm text-muted-foreground">{t('cloudSync.localNotReady')}</p>}
        {configuration.target && <SettingsCard title={t('cloudSync.destination')}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt>{t('cloudSync.server')}</dt><dd className="break-all">{configuration.target.origin}</dd>
            <dt>{t('cloudSync.account')}</dt><dd className="break-all">{configuration.target.userId}</dd>
            <dt>{t('cloudSync.tenant')}</dt><dd className="break-all">{configuration.target.tenantId}</dd>
          </dl>
          <p className="text-sm">{t(configuration.sync?.enabled ? 'cloudSync.enabled' : 'cloudSync.paused')}</p>
        </SettingsCard>}
        {configuration.sync && <SettingsCard title={t('cloudSync.scope')} description={t('cloudSync.scopeDescription')}>
          <div className="max-h-80 overflow-y-auto divide-y divide-border/50">
            {configuration.sync.available.length === 0 && <p className="py-3 text-sm text-muted-foreground">{t('cloudSync.empty')}</p>}
            {configuration.sync.available.map(session => <label key={session.appSessionId} className="flex cursor-pointer items-center gap-3 py-3 text-sm">
              <Input type="checkbox" className="size-4 shrink-0 accent-primary" checked={selected.has(session.appSessionId)} disabled={!canSave}
                onChange={event => setSelected(previous => { const next = new Set(previous); if (event.target.checked) next.add(session.appSessionId); else next.delete(session.appSessionId); return next; })} />
              <span className="min-w-0 flex-1 break-words">{session.title || t('cloudSync.untitled')}</span>
              {states.has(session.appSessionId) && <span className="shrink-0 text-xs text-muted-foreground">{t(statuses[states.get(session.appSessionId)!])}</span>}
            </label>)}
          </div>
          <label className="flex items-start gap-3 text-sm">
            <Input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={includeFuture} disabled={!canSave} onChange={event => setIncludeFuture(event.target.checked)} />
            <span>{t('cloudSync.future')}</span>
          </label>
          {configuration.sync.pendingImports > 0 && <p className="text-xs text-muted-foreground">{t('cloudSync.pendingImports', { count: configuration.sync.pendingImports })}</p>}
          {deletes > 0 && <p className="text-sm">{t('cloudSync.deletions', { count: deletes })}</p>}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void save()} disabled={!canSave}>{t(configuration.sync.enabled ? 'cloudSync.update' : 'cloudSync.authorize')}</Button>
            <Button variant="outline" onClick={() => void action('pause')} disabled={busy || !configuration.sync.enabled}>{t('cloudSync.pause')}</Button>
            <Button variant="outline" onClick={() => void action('now')} disabled={!canSave || !configuration.sync.enabled}>{t('cloudSync.syncNow')}</Button>
          </div>
          <p className="text-xs text-muted-foreground">{t('cloudSync.pauseDescription')}</p>
        </SettingsCard>}
      </>}
    </div>
  );
}
