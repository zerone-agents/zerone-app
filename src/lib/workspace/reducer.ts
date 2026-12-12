import { fileTabTitle } from './path';
import { WORKSPACE_LIMITS, type WorkspaceAction, type WorkspaceState, type WorkspaceTab } from './types';

export const initialState: WorkspaceState = {
  open: false,
  tabs: [],
  activeTabId: null,
  width: WORKSPACE_LIMITS.defaultWidth,
  fileTreeWidth: WORKSPACE_LIMITS.defaultFileTreeWidth,
  previewWidth: 400,
};

type FileWorkspaceTab = Extract<WorkspaceTab, { kind: 'file' }>;

function updateFileTab(
  state: WorkspaceState,
  tabId: string,
  update: (tab: FileWorkspaceTab) => FileWorkspaceTab,
): WorkspaceState {
  let changed = false;
  const tabs = state.tabs.map(tab => {
    if (tab.id !== tabId || tab.kind !== 'file') return tab;
    changed = true;
    return update(tab);
  });
  return changed ? { ...state, tabs } : state;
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
      return updateFileTab(state, action.tabId, tab => ({
        ...tab,
        title: fileTabTitle(action.path),
        state: {
          ...tab.state,
          currentPath: action.path,
          mode: action.mode,
          revision: action.revision,
        },
      }));
    case 'file/tree-visible':
      return updateFileTab(state, action.tabId, tab => ({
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
    case 'layout/preview-width':
      return { ...state, previewWidth: Math.max(WORKSPACE_LIMITS.minPreviewWidth, action.width) };
  }
}
