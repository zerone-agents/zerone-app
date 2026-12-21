import { fileTabTitle } from './path';
import { WORKSPACE_LIMITS, type WorkspaceAction, type WorkspaceState, type WorkspaceTab } from './types';

export const initialState: WorkspaceState = {
  open: false,
  tabs: [],
  activeTabId: null,
  width: WORKSPACE_LIMITS.defaultWidth,
  fileTreeWidth: WORKSPACE_LIMITS.defaultFileTreeWidth,
};

function updateTab(
  state: WorkspaceState,
  tabId: string,
  update: (tab: WorkspaceTab) => WorkspaceTab,
): WorkspaceState {
  const index = state.tabs.findIndex(tab => tab.id === tabId);
  if (index < 0) return state;
  const next = update(state.tabs[index]);
  if (next === state.tabs[index]) return state;
  const tabs = [...state.tabs];
  tabs[index] = next;
  return { ...state, tabs };
}

export function workspaceReducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  switch (action.type) {
    case 'workspace/open':
      return { ...state, open: true };
    case 'workspace/close':
      return { ...state, open: false };
    case 'workspace/toggle':
      return { ...state, open: !state.open };
    case 'workspace/restore':
      return action.state;
    case 'tab/create':
      return { ...state, tabs: [...state.tabs, action.tab], activeTabId: action.tab.id };
    case 'tab/activate':
      return state.tabs.some(tab => tab.id === action.tabId)
        ? { ...state, activeTabId: action.tabId }
        : state;
    case 'tab/close': {
      const index = state.tabs.findIndex(tab => tab.id === action.tabId);
      if (index < 0) return state;
      const tabs = state.tabs.filter(tab => tab.id !== action.tabId);
      if (tabs.length === 0) {
        return { ...state, open: false, tabs, activeTabId: null };
      }
      const activeTabId = state.activeTabId === action.tabId
        ? tabs[Math.max(0, index - 1)].id
        : state.activeTabId;
      return { ...state, tabs, activeTabId };
    }
    case 'file/select':
      return updateTab(state, action.tabId, tab => {
        if (tab.kind === 'diffs') {
          return { ...tab, state: { ...action.selection, mode: 'diff' } };
        }
        if (tab.kind !== 'file') return tab;
        return {
          ...tab,
          title: fileTabTitle(action.selection.currentPath),
          state: { ...tab.state, ...action.selection },
        };
      });
    case 'file/tree-visible':
      return updateTab(state, action.tabId, tab => tab.kind !== 'file' ? tab : ({
        ...tab,
        state: { ...tab.state, treeVisible: action.visible },
      }));
    case 'layout/width':
      return { ...state, width: Math.max(WORKSPACE_LIMITS.minWidth, action.width) };
    case 'layout/file-tree-width':
      return {
        ...state,
        fileTreeWidth: Math.min(
          WORKSPACE_LIMITS.maxFileTreeWidth,
          Math.max(WORKSPACE_LIMITS.minFileTreeWidth, action.width),
        ),
      };

  }
}
