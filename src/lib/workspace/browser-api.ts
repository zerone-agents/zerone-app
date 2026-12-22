export interface BrowserTarget {
  sessionId: string;
  tabId: string;
}

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BrowserFailure = 'blocked' | 'load' | 'crash';

export interface BrowserPage {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  muted: boolean;
  zoom: number; // percent
  error: BrowserFailure | null;
}

export type BrowserCommand =
  | { type: 'mount'; initialUrl?: string; directory: string }
  | { type: 'bounds'; bounds: BrowserBounds }
  | { type: 'navigate'; url: string }
  | { type: 'hide' | 'close' | 'back' | 'forward' | 'reload' | 'stop'
      | 'external' | 'mute' | 'zoomIn' | 'zoomOut' | 'zoomReset' };

export type BrowserEvent = BrowserTarget & (
  | { type: 'state'; page: BrowserPage }
  | { type: 'openTab'; url: string }
  | { type: 'address' | 'close' | 'toggle' | 'blocked' }
);

export interface WorkspaceBrowserAPI {
  send(target: BrowserTarget, command: BrowserCommand): void;
  clearSession(sessionId: string): void;
  capture(target: BrowserTarget): Promise<string | null>;
  onEvent(callback: (event: BrowserEvent) => void): () => void;
}
