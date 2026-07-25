export interface WindowSize {
  width: number;
  height: number;
}

export interface WindowBounds extends WindowSize {
  x: number;
  y: number;
}

export interface DisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const DEFAULT_MAIN_WINDOW_SIZE: WindowSize = { width: 1280, height: 860 };

export function normalizeWindowSize(
  value: unknown,
  minimum: WindowSize,
  maximum: WindowSize,
): WindowSize | null {
  if (!value || typeof value !== 'object') return null;
  const { width, height } = value as Partial<WindowSize>;
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isFinite(width) || !Number.isFinite(height)) return null;

  return {
    width: Math.min(maximum.width, Math.max(minimum.width, Math.round(width))),
    height: Math.min(maximum.height, Math.max(minimum.height, Math.round(height))),
  };
}

export function isWindowBoundsVisible(bounds: WindowBounds, displays: DisplayBounds[]): boolean {
  return displays.some((display) => (
    bounds.x < display.x + display.width
    && bounds.x + bounds.width > display.x
    && bounds.y < display.y + display.height
    && bounds.y + bounds.height > display.y
  ));
}
