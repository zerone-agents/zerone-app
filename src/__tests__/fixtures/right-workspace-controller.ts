import type { PanelContextValue } from '../../hooks/usePanel';
import { initialState } from '../../lib/workspace/reducer';

const noop = () => {};

export const rightWorkspace: PanelContextValue['rightWorkspace'] = {
  sessionId: 'session',
  state: initialState,
  terminalAvailable: false,
  openWorkspace: noop,
  closeWorkspace: noop,
  toggleWorkspace: noop,
  createTab: () => 'tab',
  activateTab: noop,
  requestCloseTab: () => true,
  setBrowserTitle: noop,
  selectFile: () => true,
  setTreeVisible: noop,
  setWidth: noop,
  setFileTreeWidth: noop,
  registerDiscardGuard: noop,
  confirmNavigation: () => true,
};
