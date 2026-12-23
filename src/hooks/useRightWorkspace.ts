'use client';

import { useCallback } from 'react';
import { createFileSelection } from '../lib/workspace/file-selection';
import { createWorkspaceTab } from '../lib/workspace/tab-registry';
import { workspaceReducer } from '../lib/workspace/reducer';
import type {
  CreateTabOptions,
  FileSelection,
  WorkspaceAction,
  WorkspaceState,
  WorkspaceTabKind,
} from '../lib/workspace/types';
import { useTerminalCapabilities } from './useTerminalCapabilities';
import { useWorkspaceGuards } from './useWorkspaceGuards';
import { useWorkspaceSessions } from './useWorkspaceSessions';

export {
  RIGHT_WORKSPACE_SESSION_DELETED_EVENT,
  evictRightWorkspaceSession,
} from './useWorkspaceSessions';

export interface RightWorkspaceController {
  /** Live session identity; async callers can reject stale completions. */
  readonly sessionId: string;
  state: WorkspaceState;
  terminalAvailable: boolean;
  openWorkspace: () => void;
  closeWorkspace: () => void;
  toggleWorkspace: () => void;
  createTab: (kind: WorkspaceTabKind, options?: CreateTabOptions) => string;
  activateTab: (tabId: string) => void;
  requestCloseTab: (tabId: string) => boolean;
  setBrowserTitle: (tabId: string, title: string) => void;
  selectFile: (tabId: string, selection: FileSelection | null) => boolean;
  setTreeVisible: (tabId: string, visible: boolean) => void;
  setWidth: (width: number) => void;
  setFileTreeWidth: (width: number) => void;
  registerDiscardGuard: (tabId: string, guard: (() => boolean) | null) => void;
  confirmNavigation: () => boolean;
}

export function useRightWorkspace(sessionId: string): RightWorkspaceController {
  const terminalAvailable = useTerminalCapabilities();
  const {
    guards,
    clearGuards,
    registerDiscardGuard,
    confirmNavigation,
  } = useWorkspaceGuards();
  const {
    cache,
    sessionRef,
    stateRef,
    replaceController,
  } = useWorkspaceSessions(sessionId, clearGuards);

  const dispatch = useCallback((action: WorkspaceAction) => {
    const next = workspaceReducer(stateRef.current, action);
    if (stateRef.current === next) return;
    stateRef.current = next;
    cache.set(sessionRef.current, next);
    replaceController({ sessionId: sessionRef.current, state: next });
  }, [cache, replaceController, sessionRef, stateRef]);

  const openWorkspace = useCallback(() => dispatch({ type: 'workspace/open' }), [dispatch]);
  const closeWorkspace = useCallback(() => dispatch({ type: 'workspace/close' }), [dispatch]);
  const toggleWorkspace = useCallback(() => dispatch({ type: 'workspace/toggle' }), [dispatch]);

  const createTab = useCallback((kind: WorkspaceTabKind, options: CreateTabOptions = {}) => {
    const id = crypto.randomUUID();
    const tab = createWorkspaceTab(kind, { id, tabs: stateRef.current.tabs }, options);
    dispatch({ type: 'tab/create', tab });
    return id;
  }, [dispatch, stateRef]);

  const activateTab = useCallback((tabId: string) => dispatch({ type: 'tab/activate', tabId }), [dispatch]);
  const requestCloseTab = useCallback((tabId: string) => {
    if (guards.get(tabId)?.() === false) return false;
    guards.delete(tabId);
    if (stateRef.current.tabs.some(tab => tab.id === tabId && tab.kind === 'browser')) {
      window.electronAPI?.browser?.send({ sessionId: sessionRef.current, tabId }, { type: 'close' });
    }
    dispatch({ type: 'tab/close', tabId });
    return true;
  }, [dispatch, guards, sessionRef, stateRef]);
  const setBrowserTitle = useCallback((tabId: string, title: string) => {
    dispatch({ type: 'browser/title', tabId, title });
  }, [dispatch]);
  const selectFile = useCallback((tabId: string, selection: FileSelection | null) => {
    if (guards.get(tabId)?.() === false) return false;
    dispatch({ type: 'file/select', tabId, selection: selection ?? createFileSelection(null) });
    return true;
  }, [dispatch, guards]);
  const setTreeVisible = useCallback((tabId: string, visible: boolean) => {
    dispatch({ type: 'file/tree-visible', tabId, visible });
  }, [dispatch]);
  const setWidth = useCallback((width: number) => dispatch({ type: 'layout/width', width }), [dispatch]);
  const setFileTreeWidth = useCallback((width: number) => {
    dispatch({ type: 'layout/file-tree-width', width });
  }, [dispatch]);

  return {
    get sessionId() { return sessionRef.current; },
    get state() { return stateRef.current; },
    terminalAvailable,
    openWorkspace,
    closeWorkspace,
    toggleWorkspace,
    createTab,
    activateTab,
    requestCloseTab,
    setBrowserTitle,
    selectFile,
    setTreeVisible,
    setWidth,
    setFileTreeWidth,
    registerDiscardGuard,
    confirmNavigation,
  };
}
