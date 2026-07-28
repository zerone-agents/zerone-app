import { syncOnce } from './sync-engine';
import { createDiagnosticLogger } from '@/lib/diagnostic-log';

const SYNC_INTERVAL = 5 * 60 * 1000; // 5 minutes
const diagnosticLog = createDiagnosticLogger({ source: 'server' });

interface SyncConfig {
  token: string;
  apiUrl: string;
}

interface SyncSchedulerState {
  intervalId: ReturnType<typeof setInterval> | null;
  isRunning: boolean;
  config: SyncConfig | null;
}

function getSchedulerState(): SyncSchedulerState {
  const globalKey = '__zerone_sync_scheduler__';
  if (!(globalThis as unknown as Record<string, SyncSchedulerState>)[globalKey]) {
    (globalThis as unknown as Record<string, SyncSchedulerState>)[globalKey] = {
      intervalId: null,
      isRunning: false,
      config: null,
    };
  }
  return (globalThis as unknown as Record<string, SyncSchedulerState>)[globalKey];
}

async function tick(): Promise<void> {
  const state = getSchedulerState();
  if (!state.config) return;

  const result = await syncOnce(state.config.token, state.config.apiUrl);
  if (result.stopped) {
    stopSyncScheduler();
  }
}

export function startSyncScheduler(token: string, apiUrl: string): void {
  const state = getSchedulerState();
  if (state.isRunning) return;

  state.config = { token, apiUrl };
  state.isRunning = true;
  tick(); // Run immediately on start

  state.intervalId = setInterval(() => {
    tick().catch((err) => {
      console.error('[sync-scheduler] Tick error:', err);
    });
  }, SYNC_INTERVAL);

  diagnosticLog.info('sync-scheduler-started');
}

export function stopSyncScheduler(): void {
  const state = getSchedulerState();
  if (!state.isRunning) return;

  if (state.intervalId) {
    clearInterval(state.intervalId);
    state.intervalId = null;
  }
  state.isRunning = false;
  state.config = null;
  diagnosticLog.info('sync-scheduler-stopped');
}

export async function syncNow(token: string, apiUrl: string): Promise<void> {
  const result = await syncOnce(token, apiUrl);
  if (result.stopped) {
    stopSyncScheduler();
  }
}

export function isSyncSchedulerRunning(): boolean {
  return getSchedulerState().isRunning;
}
