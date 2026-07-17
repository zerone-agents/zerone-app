export interface BrowserWindowForegroundState {
  isDestroyed(): boolean;
  isFocused(): boolean;
  isMinimized(): boolean;
  isVisible(): boolean;
}

export function isWindowForeground(window: BrowserWindowForegroundState | null): boolean {
  return Boolean(
    window
    && !window.isDestroyed()
    && window.isVisible()
    && !window.isMinimized()
    && window.isFocused()
  );
}
