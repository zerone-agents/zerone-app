import type { PanelContextValue } from '../../hooks/usePanel';
import { initialState } from '../../lib/workspace/reducer';

const noop = () => {};

export const rightWorkspace: PanelContextValue['rightWorkspace'] = {
  state: initialState,
  terminalAvailable: false,
  openWorkspace: noop,
  closeWorkspace: noop,
  toggleWorkspace: noop,
  createTab: () => 'tab',
  activateTab: noop,
  requestCloseTab: () => true,
  selectFile: () => true,
  setTreeVisible: noop,
  setWidth: noop,
  setFileTreeWidth: noop,
  setPreviewWidth: noop,
  registerDiscardGuard: noop,
  confirmNavigation: () => true,
};
