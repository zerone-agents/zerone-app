export interface TerminalCreatePayload {
  id: string;
  cwd: string;
  cols: number;
  rows: number;
}

export interface TerminalWritePayload {
  id: string;
  data: string;
}

export interface TerminalResizePayload {
  id: string;
  cols: number;
  rows: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseDimensions(value: Record<string, unknown>): { cols: number; rows: number } {
  if (!Number.isInteger(value.cols) || !Number.isInteger(value.rows)
    || (value.cols as number) <= 0 || (value.rows as number) <= 0) {
    throw new Error('Invalid terminal dimensions');
  }
  return { cols: value.cols as number, rows: value.rows as number };
}

export function parseTerminalCreatePayload(value: unknown): TerminalCreatePayload {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id
    || typeof value.cwd !== 'string' || !value.cwd) {
    throw new Error('Invalid terminal identity or working directory');
  }
  return { id: value.id, cwd: value.cwd, ...parseDimensions(value) };
}

export function parseTerminalWritePayload(value: unknown): TerminalWritePayload | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || typeof value.data !== 'string') {
    return undefined;
  }
  return { id: value.id, data: value.data };
}

export function parseTerminalResizePayload(value: unknown): TerminalResizePayload {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) {
    throw new Error('Invalid terminal identity');
  }
  return { id: value.id, ...parseDimensions(value) };
}

export function parseTerminalId(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    throw new Error('Invalid terminal identity');
  }
  return value;
}
