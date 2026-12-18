"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { TerminalController } from "@/hooks/useTerminal";

interface TerminalInstanceProps {
  terminal: TerminalController;
  active: boolean;
}

const DARK_THEME: ITheme = {
  foreground: "#d7dae0",
  cursor: "#e5e9f0",
  selectionBackground: "#668ac966",
  black: "#282c34", red: "#e06c75", green: "#98c379", yellow: "#e5c07b",
  blue: "#61afef", magenta: "#c678dd", cyan: "#56b6c2", white: "#abb2bf",
  brightBlack: "#828b9b", brightRed: "#f28b92", brightGreen: "#aed58e", brightYellow: "#f0d397",
  brightBlue: "#82c4ff", brightMagenta: "#d99aed", brightCyan: "#79ccd4", brightWhite: "#edf0f5",
};
const LIGHT_THEME: ITheme = {
  foreground: "#24292f",
  cursor: "#24292f",
  selectionBackground: "#388bfd40",
  black: "#24292f", red: "#b42332", green: "#176b36", yellow: "#805200",
  blue: "#0953a6", magenta: "#7839a3", cyan: "#00656e", white: "#68717c",
  brightBlack: "#606975", brightRed: "#cf222e", brightGreen: "#167641", brightYellow: "#946000",
  brightBlue: "#0969da", brightMagenta: "#8950be", brightCyan: "#047780", brightWhite: "#f6f8fa",
};

function terminalTheme(container: HTMLElement): ITheme {
  const palette = document.documentElement.classList.contains("dark") ? DARK_THEME : LIGHT_THEME;
  const background = getComputedStyle(container).backgroundColor;
  return { ...palette, background, cursorAccent: background };
}

export function TerminalInstance({ terminal, active }: TerminalInstanceProps) {
  const { available, connected, exited, create, write, resize, setOnData } = terminal;
  const containerRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const [xtermReady, setXtermReady] = useState(false);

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
        fontFamily: '"Zerone Terminal Symbols", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
        minimumContrastRatio: 4.5,
        theme: terminalTheme(container),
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
  }, [active, available, write]);

  useEffect(() => {
    const xterm = xtermRef.current;
    const container = containerRef.current;
    if (!xtermReady || !xterm || !container) return;
    // Read the applied CSS after both mode and theme-family changes.
    const observer = new MutationObserver(() => {
      xterm.options.theme = terminalTheme(container);
    });
    observer.observe(document.documentElement, {
      attributeFilter: ["class", "data-theme-family"],
    });
    return () => observer.disconnect();
  }, [xtermReady]);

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
    const xterm = xtermRef.current;
    const fitAddon = fitAddonRef.current;
    if (!xterm || !fitAddon) return;
    fitAddon.fit();
    create(xterm.cols, xterm.rows).catch(() => {
      // The owning Tab presents creation errors and controls retry.
    });
  }, [active, available, connected, create, exited, xtermReady]);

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
    <div className="relative h-full w-full overflow-hidden bg-background p-2" data-terminal-surface>
      {/* FitAddon measures its immediate parent including any padding. */}
      <div
        ref={containerRef}
        className="h-full w-full bg-background"
        onClick={() => { if (active) xtermRef.current?.focus(); }}
      />
    </div>
  );
}
