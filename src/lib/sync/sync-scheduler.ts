import { syncOnce, type SyncConfig } from './sync-engine';
import { createDiagnosticLogger } from '@/lib/diagnostic-log';

const SYNC_INTERVAL = 5 * 60 * 1000;
const diagnosticLog = createDiagnosticLogger({ source: 'server' });
type SyncConfigSource = SyncConfig | (() => Promise<SyncConfig | null>);
interface SyncSchedulerState {
  intervalId: ReturnType<typeof setInterval> | null;
  isRunning: boolean;
  config: SyncConfigSource | null;
  generation: number;
  inFlight: Promise<void> | null;
}
function getSchedulerState(): SyncSchedulerState {
  const globalKey = '__zerone_sync_scheduler_v2__';
  const globals = globalThis as unknown as Record<string, SyncSchedulerState>;
  return globals[globalKey] ??= { intervalId: null, isRunning: false, config: null, generation: 0, inFlight: null };
}
function capture(config: SyncConfigSource): SyncConfigSource {
  return typeof config === 'function' ? config : { target: { ...config.target }, credentials: { ...config.credentials } };
}
function runTick(source: SyncConfigSource, generation: number): Promise<void> {
  const state = getSchedulerState();
  if (state.inFlight) return state.inFlight;
  const run = (async () => {
    const config = typeof source === 'function' ? await source() : source;
    if (state.generation !== generation) return;
    if (!config) { stopSyncScheduler(); return; }
    const result = await syncOnce({ target: { ...config.target }, credentials: { ...config.credentials } });
    // A response from a previous configuration cannot stop its successor.
    if (result.stopped && state.generation === generation) stopSyncScheduler();
  })();
  state.inFlight = run;
  void run.finally(() => {
    if (state.inFlight === run) state.inFlight = null;
    if (state.isRunning && state.config && state.generation !== generation) scheduledTick();
  }).catch(() => {});
  return run;
}
function scheduledTick(): void {
  const state = getSchedulerState();
  if (state.config) void runTick(state.config, state.generation).catch(error => {
    diagnosticLog.error('sync-scheduler-tick-failed', { error: error instanceof Error ? error.message : String(error) });
  });
}
export function startSyncScheduler(config: SyncConfigSource): void {
  const state = getSchedulerState();
  if (state.intervalId) clearInterval(state.intervalId);
  state.config = capture(config); state.generation++; state.isRunning = true;
  scheduledTick();
  state.intervalId = setInterval(scheduledTick, SYNC_INTERVAL);
  diagnosticLog.info('sync-scheduler-started');
}
export function stopSyncScheduler(): void {
  const state = getSchedulerState();
  if (state.intervalId) clearInterval(state.intervalId);
  state.intervalId = null; state.isRunning = false; state.config = null; state.generation++;
  diagnosticLog.info('sync-scheduler-stopped');
}
export async function syncNow(config: SyncConfig): Promise<void> {
  const state = getSchedulerState();
  // A manual request also uses the single-process gate. The SQL lease remains
  // authoritative across processes and after crashes.
  await runTick(capture(config), state.generation);
}
export function isSyncSchedulerRunning(): boolean { return getSchedulerState().isRunning; }
