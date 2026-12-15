export function normalizeWorkspacePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+/g, '/');
}

export function isWorkspaceMemoryPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return /[\\/]\.workspaces[\\/][^\\/]+\.md$/i.test(normalizeWorkspacePath(path));
}

export function fileTabTitle(path: string | null): string {
  if (!path) return 'file';
  return normalizeWorkspacePath(path).split('/').pop() || path;
}

export function nextNumberedTabTitle(tabs: ReadonlyArray<{ kind: string; title: string }>, kind: 'browser' | 'terminal'): string {
  const prefix = `${kind}:`;
  const max = tabs.reduce((value, tab) => {
    if (tab.kind !== kind || !tab.title.startsWith(prefix)) return value;
    const parsed = Number(tab.title.slice(prefix.length));
    return Number.isInteger(parsed) ? Math.max(value, parsed) : value;
  }, 0);
  return `${prefix}${max + 1}`;
}

export function workspaceTabLabel(
  tab: { kind: string; title: string; state: unknown },
  labels: {
    file: string;
    memory: string;
    browser: (number: number) => string;
    terminal: (number: number) => string;
    diff: (name: string) => string;
  },
): string {
  if (tab.kind === 'file') {
    const state = tab.state as { currentPath: string | null; mode: 'file' | 'diff' };
    if (!state.currentPath) return labels.file;
    if (isWorkspaceMemoryPath(state.currentPath)) return labels.memory;
    return state.mode === 'diff' ? labels.diff(tab.title) : tab.title;
  }
  const [kind, rawNumber] = tab.title.split(':');
  const number = Number(rawNumber);
  if (!Number.isInteger(number)) return tab.title;
  return kind === 'browser' ? labels.browser(number) : labels.terminal(number);
}
