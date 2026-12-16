"use client";

import { useState, useEffect, useRef, useCallback } from "react";

export interface UseTerminalOptions {
  tabId: string;
  sessionId: string;
  cwd: string;
  active: boolean;
}

export interface TerminalController {
  isElectron: boolean;
  available: boolean;
  connected: boolean;
  exited: boolean;
  error: string | null;
  create: (cols: number, rows: number) => Promise<void>;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => Promise<void>;
  kill: () => Promise<void>;
  setOnData: (callback: (data: string) => void) => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function getTerminalAPI() {
  return typeof window !== "undefined" ? window.electronAPI?.terminal : undefined;
}

export function useTerminal({ tabId, sessionId, cwd, active }: UseTerminalOptions): TerminalController {
  const [isElectron] = useState(
    () => typeof window !== "undefined" && !!window.electronAPI?.terminal
  );
  const [available, setAvailable] = useState(false);
  const [connected, setConnected] = useState(false);
  const [exited, setExited] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const terminalIdRef = useRef<string | null>(null);
  const unsubDataRef = useRef<(() => void) | null>(null);
  const unsubExitRef = useRef<(() => void) | null>(null);
  const onDataCallbackRef = useRef<((data: string) => void) | null>(null);
  const connectedRef = useRef(false);
  const creatingRef = useRef(false);
  const lifecycleGenerationRef = useRef(0);
  const lastTerminalTimestampRef = useRef(0);
  const ownershipIdentityRef = useRef({ sessionId, tabId });
  const errorSourceRef = useRef<'capability' | 'create' | null>(null);

  const clearSubscriptions = useCallback(() => {
    unsubDataRef.current?.();
    unsubExitRef.current?.();
    unsubDataRef.current = null;
    unsubExitRef.current = null;
  }, []);

  const resetOwnership = useCallback(() => {
    const id = terminalIdRef.current;
    lifecycleGenerationRef.current++;
    creatingRef.current = false;
    clearSubscriptions();
    terminalIdRef.current = null;
    connectedRef.current = false;
    setConnected(false);
    return id;
  }, [clearSubscriptions]);

  const clearIdentityScopedError = useCallback(() => {
    if (errorSourceRef.current === 'capability') return;
    errorSourceRef.current = null;
    setError(null);
  }, []);

  useEffect(() => {
    const api = getTerminalAPI();
    if (!api) return;
    let cancelled = false;
    api.getCapabilities()
      .then((capabilities) => {
        if (cancelled) return;
        setAvailable(capabilities.available);
        errorSourceRef.current = capabilities.error ? 'capability' : null;
        setError(capabilities.error ?? null);
      })
      .catch((cause) => {
        if (cancelled) return;
        setAvailable(false);
        errorSourceRef.current = 'capability';
        setError(errorMessage(cause));
      });
    return () => { cancelled = true; };
  }, [isElectron]);

  const create = useCallback(async (cols: number, rows: number) => {
    const api = getTerminalAPI();
    const identityChanged = ownershipIdentityRef.current.sessionId !== sessionId
      || ownershipIdentityRef.current.tabId !== tabId;
    if (identityChanged) {
      const previousId = resetOwnership();
      ownershipIdentityRef.current = { sessionId, tabId };
      setExited(false);
      clearIdentityScopedError();
      if (api && previousId) void api.kill(previousId).catch(() => {});
    }
    if (!api || !available || !active || !cwd || connectedRef.current || creatingRef.current) return;

    creatingRef.current = true;
    const generation = lifecycleGenerationRef.current;
    let id: string | null = null;
    try {
      if (terminalIdRef.current) await api.kill(terminalIdRef.current);
      if (generation !== lifecycleGenerationRef.current) return;

      clearSubscriptions();
      const timestamp = Math.max(Date.now(), lastTerminalTimestampRef.current + 1);
      lastTerminalTimestampRef.current = timestamp;
      id = `term:${encodeURIComponent(sessionId)}:${encodeURIComponent(tabId)}:${timestamp}`;
      terminalIdRef.current = id;
      errorSourceRef.current = null;
      setError(null);
      setExited(false);

      unsubDataRef.current = api.onData((data) => {
        if (data.id === id && terminalIdRef.current === id) onDataCallbackRef.current?.(data.data);
      });
      unsubExitRef.current = api.onExit((data) => {
        if (data.id === id && terminalIdRef.current === id) {
          connectedRef.current = false;
          setConnected(false);
          setExited(true);
        }
      });

      await api.create({ id, cwd, cols, rows });
      if (generation !== lifecycleGenerationRef.current || terminalIdRef.current !== id) {
        await api.kill(id).catch(() => {});
        return;
      }
      connectedRef.current = true;
      creatingRef.current = false;
      setConnected(true);
    } catch (cause) {
      if (generation !== lifecycleGenerationRef.current || terminalIdRef.current !== id) return;
      resetOwnership();
      errorSourceRef.current = 'create';
      setError(errorMessage(cause));
      throw cause;
    }
  }, [active, available, clearIdentityScopedError, clearSubscriptions, cwd, resetOwnership, sessionId, tabId]);

  const write = useCallback((data: string) => {
    const api = getTerminalAPI();
    if (!api || !terminalIdRef.current) return;
    api.write(terminalIdRef.current, data);
  }, []);

  const resize = useCallback(async (cols: number, rows: number) => {
    const api = getTerminalAPI();
    if (!api || !terminalIdRef.current) return;
    await api.resize(terminalIdRef.current, cols, rows);
  }, []);

  const kill = useCallback(async () => {
    const api = getTerminalAPI();
    const id = resetOwnership();
    setExited(false);
    clearIdentityScopedError();
    if (!api || !id) return;
    try {
      await api.kill(id);
    } catch {
      // The process may already have exited; local ownership is still released.
    }
  }, [clearIdentityScopedError, resetOwnership]);

  useEffect(() => {
    if (ownershipIdentityRef.current.sessionId === sessionId
      && ownershipIdentityRef.current.tabId === tabId) return;
    ownershipIdentityRef.current = { sessionId, tabId };
    setExited(false);
    clearIdentityScopedError();
    void kill();
  }, [clearIdentityScopedError, kill, sessionId, tabId]);

  const setOnData = useCallback((callback: (data: string) => void) => {
    onDataCallbackRef.current = callback;
  }, []);

  useEffect(() => {
    return () => {
      // Intentionally invalidate any create() that resolves after this lifecycle ends.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      lifecycleGenerationRef.current++;
      creatingRef.current = false;
      clearSubscriptions();
      const id = terminalIdRef.current;
      terminalIdRef.current = null;
      const api = getTerminalAPI();
      if (api && id) api.kill(id).catch(() => {});
    };
  }, [clearSubscriptions, isElectron]);

  return { isElectron, available, connected, exited, error, create, write, resize, kill, setOnData };
}
