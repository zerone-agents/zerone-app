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
    case 'browser/title':
      return updateTab(state, action.tabId, tab => {
        if (tab.kind !== 'browser') return tab;
        // Titles are supplied by arbitrary pages. Keep controls and bidi overrides out of the Tab strip.
        const text = action.title.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').trim();
        const pageTitle = Array.from(text).slice(0, 120).join('') || undefined;
        if (tab.state.pageTitle === pageTitle) return tab;
        return { ...tab, state: { ...tab.state, pageTitle } };
      });
    case 'file/select':
    case 'file/tree-visible':
      return updateTab(state, action.tabId, tab => {
        const change = action.type === 'file/select' ? action.selection : { treeVisible: action.visible };
        if (tab.kind === 'diffs') {
          return { ...tab, state: { ...tab.state, ...change, mode: 'diff' } };
        }
        if (tab.kind !== 'file') return tab;
        return {
          ...tab,
          title: action.type === 'file/select' ? fileTabTitle(action.selection.currentPath) : tab.title,
          state: { ...tab.state, ...change },
        };
      });
    case 'layout/width':
      return { ...state, width: Math.max(WORKSPACE_LIMITS.minWidth, action.width) };
    case 'layout/file-tree-width':
      return {
        ...state,
        fileTreeWidth: Math.max(WORKSPACE_LIMITS.minFileTreeWidth, action.width),
      };

  }
}
