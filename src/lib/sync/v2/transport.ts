import { canonicalize, digestPattern, parseStrictJSON, uuidPattern, type Envelope, type TargetKey } from './protocol';
import { parseVersion } from './state';

export interface SyncCredentials { token: string }
export interface SyncCapabilities {
  protocolVersions: number[];
  projectionVersions: number[];
  digestAlgorithm: string;
  maxRequestBytes: number;
  tombstone: boolean;
  serverIdentity: string;
}
export interface RemoteSyncState {
  sourceId: string;
  version: string;
  snapshotId?: string;
  digest?: string;
  kind?: 'replace' | 'delete';
  status: 'claimed-empty' | 'claimed-legacy' | 'active' | 'deleted';
}
export interface SyncReply {
  status: 'applied' | 'duplicate' | 'superseded' | 'conflict' | 'deleted';
  state: RemoteSyncState;
}
export interface SyncTransport {
  capabilities(target: TargetKey, credentials: SyncCredentials): Promise<SyncCapabilities>;
  claim(target: TargetKey, id: string, sourceId: string, origin: 'native' | 'imported', credentials: SyncCredentials): Promise<RemoteSyncState>;
  put(target: TargetKey, envelope: Envelope, credentials: SyncCredentials): Promise<SyncReply>;
  getState(target: TargetKey, id: string, credentials: SyncCredentials): Promise<RemoteSyncState | null>;
}
export class SyncHTTPError extends Error {
  constructor(readonly status: number) { super(`Sync HTTP ${status}`); }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid sync state object');
  return value as Record<string, unknown>;
}

export function parseRemoteState(value: unknown): RemoteSyncState {
  const state = object(value);
  if (typeof state.sourceId !== 'string' || !uuidPattern.test(state.sourceId)) throw new Error('Invalid state source identity');
  if (state.status === 'claimed-empty' || state.status === 'claimed-legacy') {
    if (state.version !== '0' || state.snapshotId !== undefined || state.digest !== undefined || state.kind !== undefined) throw new Error('Claimed state has snapshot identity');
  } else {
    parseVersion(state.version);
    if (typeof state.snapshotId !== 'string' || !uuidPattern.test(state.snapshotId) || typeof state.digest !== 'string' || !digestPattern.test(state.digest)) throw new Error('Invalid state snapshot identity');
    if (!((state.status === 'active' && state.kind === 'replace') || (state.status === 'deleted' && state.kind === 'delete'))) throw new Error('Invalid state kind');
  }
  return state as unknown as RemoteSyncState;
}

function parseCapabilities(value: unknown): SyncCapabilities {
  const caps = object(value);
  for (const key of ['protocolVersions', 'projectionVersions']) {
    if (!Array.isArray(caps[key]) || !(caps[key] as unknown[]).every(item => Number.isSafeInteger(item) && Number(item) > 0)) throw new Error('Invalid sync capabilities versions');
  }
  if (!Number.isSafeInteger(caps.maxRequestBytes) || Number(caps.maxRequestBytes) <= 0 || typeof caps.digestAlgorithm !== 'string' || typeof caps.tombstone !== 'boolean' || typeof caps.serverIdentity !== 'string') throw new Error('Invalid sync capabilities');
  return caps as unknown as SyncCapabilities;
}

/** Wire verified against agent-hub PR #233 at b8591c9. No v1 fallback. */
export class FetchSyncTransport implements SyncTransport {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  private async request(target: TargetKey, path: string, credentials: SyncCredentials, method = 'GET', body?: unknown): Promise<Response> {
    const origin = new URL(target.origin);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.origin !== target.origin) throw new Error('Invalid sync target origin');
    if (!credentials.token) throw new Error('Missing sync credentials');
    return this.fetcher(`${origin.origin}/api/v2/chat/sync/${path}`, {
      method, headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: canonicalize(body) }),
      redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
  }

  async capabilities(target: TargetKey, credentials: SyncCredentials): Promise<SyncCapabilities> {
    const response = await this.request(target, 'capabilities', credentials);
    if (!response.ok) throw new SyncHTTPError(response.status);
    return parseCapabilities(parseStrictJSON(await response.text()));
  }

  async claim(target: TargetKey, id: string, sourceId: string, origin: 'native' | 'imported', credentials: SyncCredentials): Promise<RemoteSyncState> {
    const response = await this.request(target, `sessions/${encodeURIComponent(id)}/claim`, credentials, 'POST', { sourceId, origin });
    if (!response.ok) throw new SyncHTTPError(response.status);
    return parseRemoteState(parseStrictJSON(await response.text()));
  }

  async put(target: TargetKey, envelope: Envelope, credentials: SyncCredentials): Promise<SyncReply> {
    const response = await this.request(target, `sessions/${encodeURIComponent(envelope.appSessionId)}`, credentials, 'PUT', envelope);
    if (!response.ok && response.status !== 409) throw new SyncHTTPError(response.status);
    const reply = object(parseStrictJSON(await response.text()));
    if (!['applied', 'duplicate', 'superseded', 'conflict', 'deleted'].includes(String(reply.status))) throw new Error('Invalid sync reply state');
    if (response.status === 409 && reply.status !== 'conflict' && reply.status !== 'deleted') throw new Error('Invalid conflict reply state');
    return { status: reply.status as SyncReply['status'], state: parseRemoteState(reply.state) };
  }

  async getState(target: TargetKey, id: string, credentials: SyncCredentials): Promise<RemoteSyncState | null> {
    const response = await this.request(target, `sessions/${encodeURIComponent(id)}`, credentials);
    if (response.status === 404) return null;
    if (!response.ok) throw new SyncHTTPError(response.status);
    return parseRemoteState(parseStrictJSON(await response.text()));
  }
}
