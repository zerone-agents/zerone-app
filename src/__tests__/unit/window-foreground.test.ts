import assert from 'node:assert/strict';
import test from 'node:test';
import { isWindowForeground } from '../../../electron/window-foreground';

interface WindowState {
  focused: boolean;
  minimized: boolean;
  visible: boolean;
}

function window(state: WindowState) {
  return {
    isDestroyed: () => false,
    isFocused: () => state.focused,
    isMinimized: () => state.minimized,
    isVisible: () => state.visible,
  };
}

test('treats only a visible, focused, unminimized window as foreground', () => {
  assert.equal(isWindowForeground(window({ focused: true, visible: true, minimized: false })), true);
  assert.equal(isWindowForeground(window({ focused: false, visible: true, minimized: false })), false);
  assert.equal(isWindowForeground(window({ focused: true, visible: true, minimized: true })), false);
  assert.equal(isWindowForeground(window({ focused: true, visible: false, minimized: false })), false);
});
