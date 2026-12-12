export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalCreatePayload extends TerminalSize {
  id: string;
  cwd: string;
}

export interface TerminalWritePayload {
  id: string;
  data: string;
}

export interface TerminalResizePayload extends TerminalSize {
  id: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTerminalId(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function parseDimensions(value: Record<string, unknown>): TerminalSize {
  if (!isPositiveInteger(value.cols) || !isPositiveInteger(value.rows)) {
    throw new Error('Invalid terminal dimensions');
  }
  return { cols: value.cols, rows: value.rows };
}

export function parseTerminalCreatePayload(value: unknown): TerminalCreatePayload {
  const id = isRecord(value) ? readTerminalId(value.id) : undefined;
  if (!id || !isRecord(value) || typeof value.cwd !== 'string' || !value.cwd) {
    throw new Error('Invalid terminal identity or working directory');
  }
  return { id, cwd: value.cwd, ...parseDimensions(value) };
}

export function parseTerminalWritePayload(value: unknown): TerminalWritePayload | undefined {
  if (!isRecord(value)) return undefined;
  const id = readTerminalId(value.id);
  if (!id || typeof value.data !== 'string') return undefined;
  return { id, data: value.data };
}

export function parseTerminalResizePayload(value: unknown): TerminalResizePayload {
  const id = isRecord(value) ? readTerminalId(value.id) : undefined;
  if (!id || !isRecord(value)) {
    throw new Error('Invalid terminal identity');
  }
  return { id, ...parseDimensions(value) };
}

export function parseTerminalId(value: unknown): string {
  const id = readTerminalId(value);
  if (!id) {
    throw new Error('Invalid terminal identity');
  }
  return id;
}
