export type FilePreviewMode = 'file' | 'diff';

export interface FileTabState {
  currentPath: string | null;
  mode: FilePreviewMode;
  revision: string | null;
  treeVisible: boolean;
}

/** The identity needed to load, watch, edit, or diff a file preview. */
export type FileSelection = Pick<FileTabState, 'currentPath' | 'mode' | 'revision'>;

/** Browsing activity is session-local. Only the numbered Tab survives a restart. */
export interface BrowserTabState {
  initialUrl?: string;
  pageTitle?: string;
}

export interface WorkspaceTabMap {
  file: { id: string; kind: 'file'; title: string; state: FileTabState };
  diffs: { id: string; kind: 'diffs'; title: string; state: FileTabState & { mode: 'diff' } };
  browser: { id: string; kind: 'browser'; title: string; state: BrowserTabState };
  terminal: { id: string; kind: 'terminal'; title: string; state: Record<string, never> };
}

export type WorkspaceTabKind = keyof WorkspaceTabMap;
export type WorkspaceTab = WorkspaceTabMap[WorkspaceTabKind];
export type WorkspaceTabFor<K extends WorkspaceTabKind> = WorkspaceTabMap[K] & { kind: K };

export interface WorkspaceState {
  open: boolean;
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  width: number;
  fileTreeWidth: number;
}

export interface WorkspaceSnapshot extends WorkspaceState {
  version: 1;
}

export interface CreateTabOptions {
  title?: string;
  file?: Partial<FileTabState>;
  url?: string;
}

export type WorkspaceAction =
  | { type: 'workspace/open' }
  | { type: 'workspace/close' }
  | { type: 'workspace/toggle' }
  | { type: 'workspace/restore'; state: WorkspaceState }
  | { type: 'tab/create'; tab: WorkspaceTab }
  | { type: 'tab/activate'; tabId: string }
  | { type: 'tab/close'; tabId: string }
  | { type: 'browser/title'; tabId: string; title: string }
  | { type: 'file/select'; tabId: string; selection: FileSelection }
  | { type: 'file/tree-visible'; tabId: string; visible: boolean }
  | { type: 'layout/width'; width: number }
  | { type: 'layout/file-tree-width'; width: number };

export const WORKSPACE_LIMITS = {
  defaultWidth: 640,
  minWidth: 320,
  conversationMinWidth: 320,
  defaultFileTreeWidth: 220,
  minFileTreeWidth: 192,
  maxFileTreeWidthRatio: 0.6,
} as const;
