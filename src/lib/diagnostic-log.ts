import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type DiagnosticLogSource = 'main' | 'server' | 'system';
export type DiagnosticLogLevel = 'info' | 'warn' | 'error';

interface DiagnosticLoggerOptions {
  dataDir?: string;
  source: DiagnosticLogSource;
  homeDir?: string;
  maxFileBytes?: number;
  maxFiles?: number;
}

type Metadata = Record<string, unknown>;

const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_FILES = 7;
const MAX_TEXT_LENGTH = 2_000;

function defaultDataDir(): string {
  return process.env.ZERONE_DATA_DIR || path.join(os.homedir(), '.zerone');
}

function redactString(value: string, homeDir: string): string {
  const escapedHomeDir = homeDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const redacted = value
    .replace(new RegExp(escapedHomeDir, 'g'), '~')
    .replace(/\b(sk-[a-zA-Z0-9_-]{8})[a-zA-Z0-9_-]+/g, '$1***')
    .replace(/\b(anthropic-[a-zA-Z0-9_-]{4})[a-zA-Z0-9_-]+/g, '$1***')
    .replace(/\b(key-[a-zA-Z0-9_-]{4})[a-zA-Z0-9_-]+/g, '$1***')
    .replace(/(Bearer\s+)[a-zA-Z0-9_.-]{12,}/gi, '$1***')
    .replace(/\b[a-f0-9]{32,}\b/gi, (match) => `${match.slice(0, 8)}***`);
  const normalized = redacted
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized.length <= MAX_TEXT_LENGTH
    ? normalized
    : `${normalized.slice(0, MAX_TEXT_LENGTH - 14)}… [truncated]`;
}

function redactValue(value: unknown, homeDir: string, key?: string): unknown {
  if (key && /(token|secret|password|authorization|cookie|api[_-]?key)/i.test(key)) return '***';
  if (typeof value === 'string') return redactString(value, homeDir);
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message, homeDir),
      stack: value.stack ? redactString(value.stack, homeDir) : undefined,
    };
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, homeDir));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([entryKey, entryValue]) => [entryKey, redactValue(entryValue, homeDir, entryKey)]));
  }
  return value;
}

export interface DiagnosticLogger {
  info(event: string, metadata?: Metadata): void;
  warn(event: string, metadata?: Metadata): void;
  error(event: string, error: unknown, metadata?: Metadata): void;
}

export function createDiagnosticLogger(options: DiagnosticLoggerOptions): DiagnosticLogger {
  const dataDir = options.dataDir || defaultDataDir();
  const homeDir = options.homeDir || os.homedir();
  const maxFileBytes = options.maxFileBytes || DEFAULT_MAX_FILE_BYTES;
  const maxFiles = Math.max(1, options.maxFiles || DEFAULT_MAX_FILES);
  const logDir = path.join(dataDir, 'logs', options.source);
  const activeLogPath = path.join(logDir, 'diagnostic.log');

  const rotate = (nextEntryBytes: number): void => {
    try {
      if (!fs.existsSync(activeLogPath) || fs.statSync(activeLogPath).size + nextEntryBytes <= maxFileBytes) return;
      const oldestPath = path.join(logDir, `diagnostic.${maxFiles - 1}.log`);
      if (maxFiles > 1) fs.rmSync(oldestPath, { force: true });
      for (let index = maxFiles - 2; index >= 1; index--) {
        const currentPath = path.join(logDir, `diagnostic.${index}.log`);
        const nextPath = path.join(logDir, `diagnostic.${index + 1}.log`);
        if (fs.existsSync(currentPath)) fs.renameSync(currentPath, nextPath);
      }
      if (maxFiles > 1) fs.renameSync(activeLogPath, path.join(logDir, 'diagnostic.1.log'));
      else fs.rmSync(activeLogPath, { force: true });
    } catch {
      // Diagnostic logging must never interrupt the application.
    }
  };

  const write = (level: DiagnosticLogLevel, event: string, metadata?: Metadata, error?: unknown): void => {
    try {
      fs.mkdirSync(logDir, { recursive: true });
      const entry = {
        timestamp: new Date().toISOString(),
        level,
        source: options.source,
        event: redactString(event, homeDir),
        ...(metadata ? { metadata: redactValue(metadata, homeDir) } : {}),
        ...(error !== undefined ? { error: redactValue(error, homeDir) } : {}),
      };
      const line = `${JSON.stringify(entry)}\n`;
      rotate(Buffer.byteLength(line));
      fs.appendFileSync(activeLogPath, line, 'utf8');
    } catch {
      // Diagnostic logging must never interrupt the application.
    }
  };

  return {
    info: (event, metadata) => write('info', event, metadata),
    warn: (event, metadata) => write('warn', event, metadata),
    error: (event, error, metadata) => write('error', event, metadata, error),
  };
}

const CONSOLE_LOGGER_KEY = '__zerone_diagnostic_console_loggers__';

export function installDiagnosticConsoleLogger(source: Exclude<DiagnosticLogSource, 'system'>): void {
  const globalState = globalThis as typeof globalThis & { [CONSOLE_LOGGER_KEY]?: Set<string> };
  const installedSources = globalState[CONSOLE_LOGGER_KEY] || new Set<string>();
  globalState[CONSOLE_LOGGER_KEY] = installedSources;
  if (installedSources.has(source)) return;

  const logger = createDiagnosticLogger({ source });
  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = (...args: unknown[]) => {
    logger.warn('console.warn', { args });
    originalWarn.apply(console, args);
  };
  console.error = (...args: unknown[]) => {
    const [first] = args;
    const error = args.find((arg): arg is Error => arg instanceof Error) || first;
    logger.error('console.error', error, { args });
    originalError.apply(console, args);
  };
  installedSources.add(source);
}
