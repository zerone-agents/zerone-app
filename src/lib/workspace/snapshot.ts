import { WORKSPACE_LIMITS, type WorkspaceSnapshot, type WorkspaceState, type WorkspaceTab } from './types';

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

function parseTab(value: unknown): WorkspaceTab | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || typeof value.title !== 'string') {
    return undefined;
  }
  if (!isRecord(value.state)) return undefined;

  if (value.kind === 'file') {
    const state = value.state;
    if (
      !(state.currentPath === null || typeof state.currentPath === 'string')
      || !(state.mode === 'file' || state.mode === 'diff')
      || !(state.revision === null || typeof state.revision === 'string')
      || typeof state.treeVisible !== 'boolean'
    ) {
      return undefined;
    }
    return {
      id: value.id,
      kind: 'file',
      title: value.title,
      state: {
        currentPath: state.currentPath,
        mode: state.mode,
        revision: state.revision,
        treeVisible: state.treeVisible,
      },
    };
  }

  if (value.kind === 'browser' || value.kind === 'terminal') {
    return { id: value.id, kind: value.kind, title: value.title, state: {} };
  }
  return undefined;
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
      || !isFiniteNumber(value.previewWidth)
    ) {
      return undefined;
    }

    const ids = new Set<string>();
    const tabs: WorkspaceTab[] = [];
    for (const item of value.tabs) {
      const tab = parseTab(item);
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
      previewWidth: Math.max(WORKSPACE_LIMITS.minPreviewWidth, value.previewWidth),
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
  const tabs = state.tabs.map((tab): WorkspaceTab => tab.kind === 'file'
    ? {
        id: tab.id,
        kind: 'file',
        title: tab.title,
        state: {
          currentPath: tab.state.currentPath,
          mode: tab.state.mode,
          revision: tab.state.revision,
          treeVisible: tab.state.treeVisible,
        },
      }
    : { id: tab.id, kind: tab.kind, title: tab.title, state: {} });
  const snapshot: WorkspaceSnapshot = {
    version: 1,
    open: state.open,
    tabs,
    activeTabId: state.activeTabId,
    width: state.width,
    fileTreeWidth: state.fileTreeWidth,
    previewWidth: state.previewWidth,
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
