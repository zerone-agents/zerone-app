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

export function nextNumberedTabTitle(tabs: ReadonlyArray<{ kind: string; title: string }>, kind: string): string {
  const prefix = `${kind}:`;
  const max = tabs.reduce((value, tab) => {
    if (tab.kind !== kind || !tab.title.startsWith(prefix)) return value;
    const parsed = Number(tab.title.slice(prefix.length));
    return Number.isInteger(parsed) ? Math.max(value, parsed) : value;
  }, 0);
  return `${prefix}${max + 1}`;
}
