"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/components/layout/ThemeProvider";
import type { TerminalController } from "@/hooks/useTerminal";
import { useTranslation } from "@/hooks/useTranslation";

interface TerminalInstanceProps {
  terminal: TerminalController;
  active: boolean;
}

const DARK_THEME: ITheme = {
  background: "#1a1a1a",
  foreground: "#d4d4d4",
  cursor: "#d4d4d4",
  selectionBackground: "#444444",
};
const LIGHT_THEME: ITheme = {
  background: "#ffffff",
  foreground: "#1c191c",
  cursor: "#1c191c",
  selectionBackground: "#d4d4d4",
};

export function TerminalInstance({ terminal, active }: TerminalInstanceProps) {
  const { resolvedTheme } = useTheme();
  const { t } = useTranslation();
  const { available, connected, exited, error, create, write, resize, setOnData } = terminal;
  const containerRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const [xtermReady, setXtermReady] = useState(false);
  const [createFailed, setCreateFailed] = useState(false);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const theme = resolvedTheme === "light" ? LIGHT_THEME : DARK_THEME;

  // PTY output belongs to the xterm buffer, not React state.
  useEffect(() => {
    setOnData((data) => xtermRef.current?.write(data));
  }, [setOnData]);

  // Construct xterm only when this tab first becomes active and is measurable.
  useEffect(() => {
    const container = containerRef.current;
    if (!active || !available || !container || xtermRef.current) return;

    let observer: ResizeObserver | null = null;
    const initialize = () => {
      if (xtermRef.current || container.clientWidth === 0) return;
      const xterm = new XTerm({
        cursorBlink: true,
        scrollback: 5000,
        fontSize: 12,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
        theme,
      });
      const fitAddon = new FitAddon();
      xterm.loadAddon(fitAddon);
      xterm.open(container);
      xterm.onData((data) => write(data));
      xtermRef.current = xterm;
      fitAddonRef.current = fitAddon;
      fitAddon.fit();
      setXtermReady(true);
      observer?.disconnect();
    };

    observer = new ResizeObserver(initialize);
    observer.observe(container);
    initialize();
    return () => observer?.disconnect();
  }, [active, available, theme, write]);

  useEffect(() => {
    if (xtermRef.current) xtermRef.current.options.theme = theme;
  }, [theme, xtermReady]);

  const fitAndResize = useCallback(async () => {
    const container = containerRef.current;
    const xterm = xtermRef.current;
    const fitAddon = fitAddonRef.current;
    if (!active || !container || container.clientWidth === 0 || !xterm || !fitAddon) return;
    fitAddon.fit();
    if (connected) {
      try {
        await resize(xterm.cols, xterm.rows);
      } catch {
        // A concurrent process exit can make resize fail; keep the xterm buffer alive.
      }
    }
  }, [active, connected, resize]);

  useEffect(() => {
    if (!active || !xtermReady) return;
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => { void fitAndResize(); });
    observer.observe(container);
    void fitAndResize();
    return () => observer.disconnect();
  }, [active, fitAndResize, xtermReady]);

  // Create the PTY only after xterm has opened in the visible, sized container.
  useEffect(() => {
    if (!active || !available || !xtermReady || connected || exited) return;
    let cancelled = false;
    const xterm = xtermRef.current;
    const fitAddon = fitAddonRef.current;
    if (!xterm || !fitAddon) return;
    fitAddon.fit();
    create(xterm.cols, xterm.rows).catch(() => {
      if (!cancelled) setCreateFailed(true);
    });
    return () => { cancelled = true; };
  }, [active, available, connected, create, exited, retryAttempt, xtermReady]);

  useEffect(() => {
    if (active) xtermRef.current?.focus();
  }, [active, xtermReady]);

  // Inactive tabs keep their xterm buffer; only unmount disposes it.
  useEffect(() => {
    return () => {
      xtermRef.current?.dispose();
      xtermRef.current = null;
      fitAddonRef.current = null;
    };
  }, []);

  return (
    <div className="relative h-full w-full overflow-hidden bg-background" data-terminal-surface>
      <div
        ref={containerRef}
        className="h-full w-full p-2"
        onClick={() => { if (active) xtermRef.current?.focus(); }}
      />
      {(createFailed || error) && !connected && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/95 p-4 text-sm text-muted-foreground">
          <span role="alert">{t("terminal.createFailed")}</span>
          {createFailed && (
            <Button variant="outline" size="sm" onClick={() => {
              setCreateFailed(false);
              setRetryAttempt((attempt) => attempt + 1);
            }}>
              {t("terminal.retry")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
