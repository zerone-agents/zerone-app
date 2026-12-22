import { fileTabTitle, isWorkspaceMemoryPath, nextNumberedTabTitle } from './path';
import type {
  CreateTabOptions,
  WorkspaceTab,
  WorkspaceTabFor,
  WorkspaceTabKind,
} from './types';

type TabStateRecord = Record<string, unknown>;

export type WorkspaceTabLabels = {
  file: string;
  diffs: string;
  memory: string;
  diff: (name: string) => string;
} & {
  [K in Exclude<WorkspaceTabKind, 'file' | 'diffs'>]: (number: number) => string;
};

export interface CreateWorkspaceTabContext {
  id: string;
  tabs: readonly WorkspaceTab[];
}

interface TabIdentity {
  id: string;
  title: string;
}

export interface WorkspaceTabHandler<K extends WorkspaceTabKind> {
  create: (context: CreateWorkspaceTabContext, options: CreateTabOptions) => WorkspaceTabFor<K>;
  parse: (state: TabStateRecord, identity: TabIdentity) => WorkspaceTabFor<K> | undefined;
  serialize: (tab: WorkspaceTabFor<K>) => WorkspaceTabFor<K>;
  label: (tab: WorkspaceTabFor<K>, labels: WorkspaceTabLabels) => string;
}

function isRecord(value: unknown): value is TabStateRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberedTabLabel(title: string, expectedKind: string, label: (number: number) => string): string {
  const [kind, rawNumber] = title.split(':');
  const number = Number(rawNumber);
  return kind === expectedKind && Number.isInteger(number) ? label(number) : title;
}

export const workspaceTabHandlers: {
  [K in WorkspaceTabKind]: WorkspaceTabHandler<K>;
} = {
  file: {
    create({ id }, options) {
      const currentPath = options.file?.currentPath ?? null;
      return {
        id,
        kind: 'file',
        title: options.title ?? fileTabTitle(currentPath),
        state: {
          currentPath,
          mode: options.file?.mode ?? 'file',
          revision: options.file?.revision ?? null,
          treeVisible: options.file?.treeVisible ?? true,
        },
      };
    },
    parse(state, identity) {
      if (
        !(state.currentPath === null || typeof state.currentPath === 'string')
        || !(state.mode === 'file' || state.mode === 'diff')
        || !(state.revision === null || typeof state.revision === 'string')
        || typeof state.treeVisible !== 'boolean'
      ) {
        return undefined;
      }
      return {
        ...identity,
        kind: 'file',
        state: {
          currentPath: state.currentPath,
          mode: state.mode,
          revision: state.revision,
          treeVisible: state.treeVisible,
        },
      };
    },
    serialize(tab) {
      return {
        id: tab.id,
        kind: 'file',
        title: tab.title,
        state: {
          currentPath: tab.state.currentPath,
          mode: tab.state.mode,
          revision: tab.state.revision,
          treeVisible: tab.state.treeVisible,
        },
      };
    },
    label(tab, labels) {
      if (!tab.state.currentPath) return labels.file;
      if (isWorkspaceMemoryPath(tab.state.currentPath)) return labels.memory;
      return tab.state.mode === 'diff' ? labels.diff(tab.title) : tab.title;
    },
  },
  diffs: {
    create({ id }) {
      return { id, kind: 'diffs', title: 'diffs', state: { currentPath: null, mode: 'diff', revision: null, treeVisible: true } };
    },
    parse({ currentPath, mode, revision, treeVisible = true }, { id }) {
      if (mode !== 'diff' || (currentPath !== null && typeof currentPath !== 'string')
        || (revision !== null && typeof revision !== 'string') || typeof treeVisible !== 'boolean') return undefined;
      return { id, kind: 'diffs', title: 'diffs', state: { currentPath, mode, revision, treeVisible } };
    },
    serialize({ id, state: { currentPath, revision, treeVisible } }) {
      return { id, kind: 'diffs', title: 'diffs', state: { currentPath, mode: 'diff', revision, treeVisible } };
    },
    label(_tab, labels) {
      return labels.diffs;
    },
  },
  browser: {
    create({ id, tabs }, options) {
      return {
        id,
        kind: 'browser',
        title: options.title ?? nextNumberedTabTitle(tabs, 'browser'),
        state: options.url ? { initialUrl: options.url } : {},
      };
    },
    parse(_state, identity) {
      return { ...identity, kind: 'browser', state: {} };
    },
    serialize(tab) {
      return { id: tab.id, kind: 'browser', title: tab.title, state: {} };
    },
    label(tab, labels) {
      return tab.state.pageTitle || numberedTabLabel(tab.title, 'browser', labels.browser);
    },
  },
  terminal: {
    create({ id, tabs }, options) {
      return {
        id,
        kind: 'terminal',
        title: options.title ?? nextNumberedTabTitle(tabs, 'terminal'),
        state: {},
      };
    },
    parse(_state, identity) {
      return { ...identity, kind: 'terminal', state: {} };
    },
    serialize(tab) {
      return { id: tab.id, kind: 'terminal', title: tab.title, state: {} };
    },
    label(tab, labels) {
      return numberedTabLabel(tab.title, 'terminal', labels.terminal);
    },
  },
};

export function isWorkspaceTabKind(value: unknown): value is WorkspaceTabKind {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(workspaceTabHandlers, value);
}

export function getWorkspaceTabHandler<K extends WorkspaceTabKind>(kind: K): WorkspaceTabHandler<K> {
  const handler = workspaceTabHandlers[kind];
  if (!handler) throw new Error(`Unsupported workspace tab kind: ${String(kind)}`);
  return handler;
}

export function createWorkspaceTab<K extends WorkspaceTabKind>(
  kind: K,
  context: CreateWorkspaceTabContext,
  options: CreateTabOptions = {},
): WorkspaceTabFor<K> {
  return getWorkspaceTabHandler(kind).create(context, options);
}

export function parseWorkspaceTab(value: unknown): WorkspaceTab | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || typeof value.title !== 'string') {
    return undefined;
  }
  if (!isRecord(value.state) || !isWorkspaceTabKind(value.kind)) return undefined;
  return getWorkspaceTabHandler(value.kind).parse(value.state, { id: value.id, title: value.title });
}

export function serializeWorkspaceTab<K extends WorkspaceTabKind>(tab: WorkspaceTabFor<K>): WorkspaceTabFor<K> {
  const handler: WorkspaceTabHandler<K> = getWorkspaceTabHandler<K>(tab.kind);
  return handler.serialize(tab);
}

export function workspaceTabLabel<K extends WorkspaceTabKind>(
  tab: WorkspaceTabFor<K>,
  labels: WorkspaceTabLabels,
): string {
  const handler: WorkspaceTabHandler<K> = getWorkspaceTabHandler<K>(tab.kind);
  return handler.label(tab, labels);
}

export function assertNeverWorkspaceTab(value: never): never {
  const kind = typeof value === 'object' && value !== null
    ? (value as { kind?: unknown }).kind
    : value;
  throw new Error(`Unsupported workspace tab kind: ${String(kind)}`);
}
