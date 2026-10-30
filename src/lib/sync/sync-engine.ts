import { getDb } from '@/lib/db/connection';
import { createDiagnosticLogger } from '@/lib/diagnostic-log';
import { syncTargetOnce } from './v2/coordinator';
import { FetchSyncTransport, type SyncCredentials } from './v2/transport';
import type { TargetKey } from './v2/protocol';

const diagnosticLog = createDiagnosticLogger({ source: 'server' });
export interface SyncConfig { target: TargetKey; credentials: SyncCredentials }
export interface SyncResult { success: boolean; stopped: boolean }

/** Read existing consent only. Authentication never creates or enables bindings. */
export function resolveSyncConfig(token: string, apiUrl: string, user: { id: string; tenant_id: string } | null): SyncConfig | null {
  if (!token || !user?.id || !user.tenant_id) return null;
  const origin = new URL(apiUrl).origin;
  const targets = getDb().prepare(`SELECT server_identity AS serverIdentity,origin,tenant_id AS tenantId,user_id AS userId
    FROM cloud_sync_targets WHERE origin=? AND tenant_id=? AND user_id=? AND enabled=1`)
    .all(origin, user.tenant_id, user.id) as TargetKey[];
  // Multiple server identities at one origin require explicit reconfiguration.
  return targets.length === 1 ? { target: targets[0], credentials: { token } } : null;
}

export async function syncOnce(config: SyncConfig): Promise<SyncResult> {
  const result = await syncTargetOnce(getDb(), config.target, new FetchSyncTransport(), config.credentials);
  diagnosticLog.info('sync-completed', { status: result.status, sessions: result.sessions.length,
    acknowledged: result.sessions.filter(session => session.status === 'acknowledged').length });
  return {
    success: result.status === 'ok' && result.sessions.every(session => session.status === 'acknowledged'),
    stopped: ['paused','not-ready','unsupported','unauthorized'].includes(result.status),
  };
}
