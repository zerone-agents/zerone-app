import { WORKSPACE_LIMITS, type WorkspaceSnapshot, type WorkspaceState, type WorkspaceTab } from './types';
import { parseWorkspaceTab, serializeWorkspaceTab } from './tab-registry';

const LEGACY_CLEARED_KEY = 'zerone:right-workspace:legacy-cleared';
const LEGACY_KEYS = [
  'zerone:file-tree-open',
  'zerone:file-tree-width',
  'zerone:preview-width',
  'zerone:preview-file',
] as const;
const LEGACY_SESSION_PREFIXES = [
  'zerone:preview-open:',
  'zerone:preview-file:',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function workspaceStorageKey(sessionId: string): string {
  return `zerone:right-workspace:${sessionId}`;
}

export function parseWorkspaceSnapshot(raw: string | null | undefined): WorkspaceSnapshot | undefined {
  if (!raw) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      !isRecord(value)
      || value.version !== 1
      || typeof value.open !== 'boolean'
      || !Array.isArray(value.tabs)
      || !(value.activeTabId === null || typeof value.activeTabId === 'string')
      || !isFiniteNumber(value.width)
      || !isFiniteNumber(value.fileTreeWidth)
    ) {
      return undefined;
    }

    const ids = new Set<string>();
    const tabs: WorkspaceTab[] = [];
    for (const item of value.tabs) {
      const tab = parseWorkspaceTab(item);
      if (!tab || ids.has(tab.id)) return undefined;
      ids.add(tab.id);
      tabs.push(tab);
    }
    const activeTabId = value.activeTabId !== null && ids.has(value.activeTabId)
      ? value.activeTabId
      : tabs[0]?.id ?? null;

    return {
      version: 1,
      open: value.open,
      tabs,
      activeTabId,
      width: Math.max(WORKSPACE_LIMITS.minWidth, value.width),
      fileTreeWidth: Math.min(
        WORKSPACE_LIMITS.maxFileTreeWidth,
        Math.max(WORKSPACE_LIMITS.minFileTreeWidth, value.fileTreeWidth),
      ),
    };
  } catch {
    return undefined;
  }
}

export function removeWorkspaceSnapshot(sessionId: string): void {
  try {
    localStorage.removeItem(workspaceStorageKey(sessionId));
  } catch {
    // Storage can be unavailable in non-browser contexts or blocked by the browser.
  }
}

export function removeWorkspaceSnapshots(sessionIds: Iterable<string>): void {
  for (const sessionId of sessionIds) removeWorkspaceSnapshot(sessionId);
}

export function serializeWorkspaceSnapshot(state: WorkspaceState): string {
  const tabs: WorkspaceTab[] = state.tabs.map(tab => serializeWorkspaceTab(tab));
  const snapshot: WorkspaceSnapshot = {
    version: 1,
    open: state.open,
    tabs,
    activeTabId: state.activeTabId,
    width: state.width,
    fileTreeWidth: state.fileTreeWidth,
  };
  return JSON.stringify(snapshot);
}

export function clearLegacyWorkspaceStorage(): void {
  try {
    if (localStorage.getItem(LEGACY_CLEARED_KEY) === '1') return;
    const keys: string[] = [...LEGACY_KEYS];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && LEGACY_SESSION_PREFIXES.some(prefix => key.startsWith(prefix))) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
    localStorage.setItem(LEGACY_CLEARED_KEY, '1');
  } catch {
    // Storage can be unavailable in non-browser contexts or blocked by the browser.
  }
}
