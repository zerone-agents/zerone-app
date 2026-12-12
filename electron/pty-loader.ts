import { createRequire } from 'node:module';
import path from 'node:path';

export interface PtyProcess {
  pid: number;
  onData: (callback: (data: string) => void) => { dispose: () => void };
  onExit: (callback: (event: { exitCode: number; signal?: number }) => void) => { dispose: () => void };
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  kill: (signal?: string) => void;
}

export interface NodePtyModule {
  spawn: (
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
      useConpty?: boolean;
    },
  ) => PtyProcess;
}

export type PtyFactory = (
  file: string,
  args: string[],
  options: {
    name: string;
    cols: number;
    rows: number;
    cwd: string;
    env: Record<string, string>;
    useConpty?: boolean;
  },
) => PtyProcess;

export interface TerminalCapabilities {
  available: boolean;
  error?: string;
}

let cachedFactory: PtyFactory | null = null;

function defaultNodePtyLoader(): NodePtyModule {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('node-pty') as NodePtyModule;
  } catch (error) {
    if (!process.resourcesPath) throw error;
    const requireResources = createRequire(path.join(process.resourcesPath, 'package.json'));
    return requireResources(path.join(process.resourcesPath, 'node_modules', 'node-pty')) as NodePtyModule;
  }
}

export function createNodePtyFactory(loader: () => NodePtyModule = defaultNodePtyLoader): PtyFactory {
  return (file, args, options) => loader().spawn(file, args, options);
}

export function readTerminalCapabilities(loader: () => NodePtyModule = defaultNodePtyLoader): TerminalCapabilities {
  try {
    if (!cachedFactory) cachedFactory = createNodePtyFactory(loader);
    loader();
    return { available: true };
  } catch (error) {
    return { available: false, error: error instanceof Error ? error.message : String(error) };
  }
}
