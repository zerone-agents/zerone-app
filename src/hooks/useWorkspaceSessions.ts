'use client';

import { useEffect, useLayoutEffect, useReducer, useRef, useState, type MutableRefObject } from 'react';
import { initialState } from '../lib/workspace/reducer';
import {
  clearLegacyWorkspaceStorage,
  parseWorkspaceSnapshot,
  removeWorkspaceSnapshot,
  serializeWorkspaceSnapshot,
  workspaceStorageKey,
} from '../lib/workspace/snapshot';
import type { WorkspaceState } from '../lib/workspace/types';

export const RIGHT_WORKSPACE_SESSION_DELETED_EVENT = 'zerone:right-workspace:session-deleted';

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

export function evictRightWorkspaceSession(sessionId: string): void {
  removeWorkspaceSnapshot(sessionId);
  if (typeof window === 'undefined') return;
  window.electronAPI?.browser?.clearSession(sessionId);
  window.dispatchEvent(new CustomEvent(RIGHT_WORKSPACE_SESSION_DELETED_EVENT, { detail: sessionId }));
}

interface WorkspaceSessionsResult {
  activeSessionId: string;
  state: WorkspaceState;
  cache: Map<string, WorkspaceState>;
  sessionRef: MutableRefObject<string>;
  stateRef: MutableRefObject<WorkspaceState>;
  replaceController: (next: ControllerState) => void;
}

/** Owns per-session workspace state, snapshot persistence, and deletion lifecycle. */
export function useWorkspaceSessions(sessionId: string, clearGuards: () => void): WorkspaceSessionsResult {
  const [cache] = useState(() => new Map<string, WorkspaceState>());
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
    clearGuards();
    const restored = cache.get(sessionId) ?? loadWorkspace(sessionId);
    cache.set(sessionId, restored);
    sessionRef.current = sessionId;
    stateRef.current = restored;
    replaceController({ sessionId, state: restored });
  }, [activeSessionId, cache, clearGuards, sessionId, state]);

  useLayoutEffect(() => {
    sessionRef.current = activeSessionId;
    stateRef.current = state;
  }, [activeSessionId, state]);

  useEffect(() => {
    const handleSessionDeleted = (event: Event) => {
      const deletedSessionId = (event as CustomEvent<string>).detail;
      if (typeof deletedSessionId !== 'string') return;
      deletedSessionsRef.current.add(deletedSessionId);
      cache.delete(deletedSessionId);
      if (activeSessionId !== deletedSessionId) return;
      clearGuards();
      stateRef.current = initialState;
      replaceController({ sessionId: deletedSessionId, state: initialState });
    };
    window.addEventListener(RIGHT_WORKSPACE_SESSION_DELETED_EVENT, handleSessionDeleted);
    return () => window.removeEventListener(RIGHT_WORKSPACE_SESSION_DELETED_EVENT, handleSessionDeleted);
  }, [activeSessionId, cache, clearGuards]);

  useEffect(() => {
    if (deletedSessionsRef.current.has(activeSessionId)) return;
    cache.set(activeSessionId, state);
    try {
      localStorage.setItem(workspaceStorageKey(activeSessionId), serializeWorkspaceSnapshot(state));
    } catch {
      // Storage can be unavailable or full without preventing workspace use.
    }
  }, [cache, activeSessionId, state]);

  return {
    activeSessionId,
    state,
    cache,
    sessionRef,
    stateRef,
    replaceController,
  };
}
