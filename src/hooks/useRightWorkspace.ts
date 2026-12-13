'use client';

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { fileTabTitle, nextNumberedTabTitle } from '../lib/workspace/path';
import { initialState, workspaceReducer } from '../lib/workspace/reducer';
import {
  clearLegacyWorkspaceStorage,
  parseWorkspaceSnapshot,
  removeWorkspaceSnapshot,
  serializeWorkspaceSnapshot,
  workspaceStorageKey,
} from '../lib/workspace/snapshot';
import type {
  CreateTabOptions,
  FilePreviewMode,
  WorkspaceAction,
  WorkspaceState,
  WorkspaceTab,
  WorkspaceTabKind,
} from '../lib/workspace/types';
import { useTerminalCapabilities } from './useTerminalCapabilities';

export const RIGHT_WORKSPACE_SESSION_DELETED_EVENT = 'zerone:right-workspace:session-deleted';

export function evictRightWorkspaceSession(sessionId: string): void {
  removeWorkspaceSnapshot(sessionId);
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(RIGHT_WORKSPACE_SESSION_DELETED_EVENT, { detail: sessionId }));
}

export interface RightWorkspaceController {
  state: WorkspaceState;
  terminalAvailable: boolean;
  openWorkspace: () => void;
  closeWorkspace: () => void;
  toggleWorkspace: () => void;
  createTab: (kind: WorkspaceTabKind, options?: CreateTabOptions) => string;
  activateTab: (tabId: string) => void;
  requestCloseTab: (tabId: string) => boolean;
  selectFile: (tabId: string, path: string | null, mode?: FilePreviewMode, revision?: string | null) => boolean;
  setTreeVisible: (tabId: string, visible: boolean) => void;
  setWidth: (width: number) => void;
  setFileTreeWidth: (width: number) => void;
  setPreviewWidth: (width: number) => void;
  registerDiscardGuard: (tabId: string, guard: (() => boolean) | null) => void;
  confirmNavigation: () => boolean;
}

interface ControllerState {
  sessionId: string;
  state: WorkspaceState;
}

function controllerReducer(_state: ControllerState, action: ControllerState): ControllerState {
  return action;
}

function loadWorkspace(sessionId: string): WorkspaceState {
  try {
    const snapshot = parseWorkspaceSnapshot(localStorage.getItem(workspaceStorageKey(sessionId)));
    return snapshot ?? initialState;
  } catch {
    return initialState;
  }
}

export function useRightWorkspace(sessionId: string): RightWorkspaceController {
  const terminalAvailable = useTerminalCapabilities();
  const [cache] = useState(() => new Map<string, WorkspaceState>());
  const [guards] = useState(() => new Map<string, () => boolean>());
  const deletedSessionsRef = useRef(new Set<string>());
  const [controller, replaceController] = useReducer(
    controllerReducer,
    sessionId,
    (initialSessionId): ControllerState => {
      clearLegacyWorkspaceStorage();
      const restored = loadWorkspace(initialSessionId);
      cache.set(initialSessionId, restored);
      return { sessionId: initialSessionId, state: restored };
    },
  );
  const { sessionId: activeSessionId, state } = controller;
  const sessionRef = useRef(activeSessionId);
  const stateRef = useRef(state);

  useLayoutEffect(() => {
    if (activeSessionId === sessionId) return;
    cache.set(activeSessionId, state);
    guards.clear();
    const restored = cache.get(sessionId) ?? loadWorkspace(sessionId);
    cache.set(sessionId, restored);
    sessionRef.current = sessionId;
    stateRef.current = restored;
    replaceController({ sessionId, state: restored });
  }, [activeSessionId, cache, guards, sessionId, state]);

  useLayoutEffect(() => {
    sessionRef.current = activeSessionId;
    stateRef.current = state;
  }, [activeSessionId, state]);

  useEffect(() => {
    const handleSessionDeleted = (event: Event) => {
      const sessionId = (event as CustomEvent<string>).detail;
      if (typeof sessionId !== 'string') return;
      deletedSessionsRef.current.add(sessionId);
      cache.delete(sessionId);
      if (activeSessionId !== sessionId) return;
      guards.clear();
      stateRef.current = initialState;
      replaceController({ sessionId, state: initialState });
    };
    window.addEventListener(RIGHT_WORKSPACE_SESSION_DELETED_EVENT, handleSessionDeleted);
    return () => window.removeEventListener(RIGHT_WORKSPACE_SESSION_DELETED_EVENT, handleSessionDeleted);
  }, [activeSessionId, cache, guards]);

  useEffect(() => {
    if (deletedSessionsRef.current.has(activeSessionId)) return;
    cache.set(activeSessionId, state);
    try {
      localStorage.setItem(workspaceStorageKey(activeSessionId), serializeWorkspaceSnapshot(state));
    } catch {
      // Storage can be unavailable or full without preventing workspace use.
    }
  }, [cache, activeSessionId, state]);

  const dispatch = useCallback((action: WorkspaceAction) => {
    const next = workspaceReducer(stateRef.current, action);
    stateRef.current = next;
    cache.set(sessionRef.current, next);
    replaceController({ sessionId: sessionRef.current, state: next });
  }, [cache]);

  const openWorkspace = useCallback(() => dispatch({ type: 'workspace/open' }), [dispatch]);
  const closeWorkspace = useCallback(() => dispatch({ type: 'workspace/close' }), [dispatch]);
  const toggleWorkspace = useCallback(() => dispatch({ type: 'workspace/toggle' }), [dispatch]);

  const createTab = useCallback((kind: WorkspaceTabKind, options: CreateTabOptions = {}) => {
    const id = crypto.randomUUID();
    let tab: WorkspaceTab;
    if (kind === 'file') {
      const currentPath = options.file?.currentPath ?? null;
      tab = {
        id,
        kind,
        title: options.title ?? fileTabTitle(currentPath),
        state: {
          currentPath,
          mode: options.file?.mode ?? 'file',
          revision: options.file?.revision ?? null,
          treeVisible: options.file?.treeVisible ?? true,
        },
      };
    } else {
      tab = {
        id,
        kind,
        title: options.title ?? nextNumberedTabTitle(stateRef.current.tabs, kind),
        state: {},
      };
    }
    dispatch({ type: 'tab/create', tab });
    return id;
  }, [dispatch]);

  const activateTab = useCallback((tabId: string) => dispatch({ type: 'tab/activate', tabId }), [dispatch]);
  const requestCloseTab = useCallback((tabId: string) => {
    if (guards.get(tabId)?.() === false) return false;
    guards.delete(tabId);
    dispatch({ type: 'tab/close', tabId });
    return true;
  }, [dispatch, guards]);
  const selectFile = useCallback((
    tabId: string,
    path: string | null,
    mode: FilePreviewMode = 'file',
    revision: string | null = null,
  ) => {
    if (guards.get(tabId)?.() === false) return false;
    dispatch({ type: 'file/select', tabId, path, mode, revision });
    return true;
  }, [dispatch, guards]);
  const setTreeVisible = useCallback((tabId: string, visible: boolean) => {
    dispatch({ type: 'file/tree-visible', tabId, visible });
  }, [dispatch]);
  const setWidth = useCallback((width: number) => dispatch({ type: 'layout/width', width }), [dispatch]);
  const setFileTreeWidth = useCallback((width: number) => {
    dispatch({ type: 'layout/file-tree-width', width });
  }, [dispatch]);
  const setPreviewWidth = useCallback((width: number) => {
    dispatch({ type: 'layout/preview-width', width });
  }, [dispatch]);
  const registerDiscardGuard = useCallback((tabId: string, guard: (() => boolean) | null) => {
    if (guard) guards.set(tabId, guard);
    else guards.delete(tabId);
  }, [guards]);
  const confirmNavigation = useCallback(() => {
    for (const guard of guards.values()) {
      if (!guard()) return false;
    }
    return true;
  }, [guards]);

  return {
    state,
    terminalAvailable,
    openWorkspace,
    closeWorkspace,
    toggleWorkspace,
    createTab,
    activateTab,
    requestCloseTab,
    selectFile,
    setTreeVisible,
    setWidth,
    setFileTreeWidth,
    setPreviewWidth,
    registerDiscardGuard,
    confirmNavigation,
  };
}
