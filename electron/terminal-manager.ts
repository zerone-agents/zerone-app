import {
  createNodePtyFactory,
  readTerminalCapabilities,
  type PtyFactory,
  type PtyProcess,
  type TerminalCapabilities,
} from './pty-loader';

export interface TerminalCreateOptions {
  cwd: string;
  cols: number;
  rows: number;
  shellEnv?: Record<string, string>;
  env?: Record<string, string>;
}

interface TerminalInstance {
  process: PtyProcess;
  cwd: string;
  dataSubscription: { dispose: () => void };
  exitSubscription: { dispose: () => void };
}

// TerminalManager — manages real PTY processes and their subscriptions.
export class TerminalManager {
  private terminals = new Map<string, TerminalInstance>();
  private onData: ((id: string, data: string) => void) | null = null;
  private onExit: ((id: string, code: number) => void) | null = null;
  private readonly loadFactory: () => PtyFactory;
  private factory: PtyFactory | null = null;
  private capabilities: TerminalCapabilities | null = null;

  constructor(factory?: () => PtyFactory, private readonly isDev = false) {
    this.loadFactory = factory ?? (() => {
      const capabilities = readTerminalCapabilities();
      if (!capabilities.available) {
        throw new Error(capabilities.error ?? 'PTY unavailable');
      }
      return createNodePtyFactory();
    });
  }

  getCapabilities(): TerminalCapabilities {
    if (this.capabilities) return this.capabilities;
    try {
      this.factory = this.loadFactory();
      this.capabilities = { available: true };
    } catch (error) {
      this.capabilities = {
        available: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    return this.capabilities;
  }

  setOnData(handler: (id: string, data: string) => void): () => void {
    this.onData = handler;
    return () => {
      if (this.onData === handler) this.onData = null;
    };
  }

  setOnExit(handler: (id: string, code: number) => void): () => void {
    this.onExit = handler;
    return () => {
      if (this.onExit === handler) this.onExit = null;
    };
  }

  create(id: string, opts: TerminalCreateOptions): void {
    const capabilities = this.getCapabilities();
    if (!capabilities.available || !this.factory) {
      throw new Error(capabilities.error ?? 'PTY unavailable');
    }

    if (this.terminals.has(id)) {
      this.kill(id);
    }

    const shell = this.getShell();
    const shellArgs = this.getShellArgs();

    const env: Record<string, string> = {
      ...process.env as Record<string, string>,
      ...opts.shellEnv,
      ...opts.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      COLUMNS: String(opts.cols),
      LINES: String(opts.rows),
    };
    // Allow launching Zerone inside the terminal
    delete env.ZERONE;
    // A dev launcher may suppress its own logs' colors, not the interactive shell's.
    if (this.isDev && opts.env?.NO_COLOR === undefined) delete env.NO_COLOR;

    const child = this.factory(shell, shellArgs, {
      name: 'xterm-256color',
      cols: opts.cols,
      rows: opts.rows,
      cwd: opts.cwd,
      env,
      useConpty: process.platform === 'win32',
    });

    const dataSubscription = child.onData((data) => {
      this.onData?.(id, data);
    });

    const exitSubscription = child.onExit(({ exitCode }) => {
      if (this.terminals.get(id)?.process !== child) return;
      this.terminals.delete(id);
      dataSubscription.dispose();
      exitSubscription.dispose();
      this.onExit?.(id, exitCode);
    });

    this.terminals.set(id, {
      process: child,
      cwd: opts.cwd,
      dataSubscription,
      exitSubscription,
    });
  }

  write(id: string, data: string): void {
    const terminal = this.terminals.get(id);
    if (!terminal) return;
    terminal.process.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const terminal = this.terminals.get(id);
    if (!terminal) return;
    terminal.process.resize(cols, rows);
  }

  kill(id: string): void {
    const terminal = this.terminals.get(id);
    if (!terminal) return;
    this.terminals.delete(id);
    terminal.dataSubscription.dispose();
    terminal.exitSubscription.dispose();
    try {
      terminal.process.kill();
    } catch {
      // already dead
    }
  }

  killAll(): void {
    for (const [id] of [...this.terminals]) {
      this.kill(id);
    }
  }

  private getShell(): string {
    if (process.platform === 'win32') {
      return this.findGitBash() || process.env.COMSPEC || 'cmd.exe';
    }
    return process.env.SHELL || '/bin/zsh';
  }

  private getShellArgs(): string[] {
    if (process.platform === 'win32') {
      return [];
    }
    // Interactive login shell
    return ['-il'];
  }

  private findGitBash(): string | null {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path');

    // Common paths
    const commonPaths = [
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    ];
    for (const p of commonPaths) {
      if (fs.existsSync(p)) return p;
    }

    // Try to find via 'where git'
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { execFileSync } = require('child_process');
      const whereResult = execFileSync('where', ['git'], {
        timeout: 3000, encoding: 'utf-8', shell: true, stdio: 'pipe',
      });
      for (const line of whereResult.trim().split(/\r?\n/)) {
        const gitExe = line.trim();
        if (!gitExe) continue;
        const gitDir = path.dirname(path.dirname(gitExe));
        const bashPath = path.join(gitDir, 'bin', 'bash.exe');
        if (fs.existsSync(bashPath)) return bashPath;
      }
    } catch {
      // ignore
    }

    return null;
  }
}
