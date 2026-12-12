import type { WebContents } from 'electron';

interface TerminalCleanupTarget {
  killAll: () => void;
}

export function registerMainRendererTerminalCleanup(
  webContents: Pick<WebContents, 'on'>,
  terminals: TerminalCleanupTarget,
  reportDiagnostic: (event: string, details: Record<string, unknown>) => void,
): void {
  webContents.on('render-process-gone', (_event, details) => {
    reportDiagnostic('main-window-render-process-gone', { details });
    terminals.killAll();
  });
}
