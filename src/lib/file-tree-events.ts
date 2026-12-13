export type FileTreeEventScope = 'all' | 'instance';

export function shouldHandleFileTreeEvent(event: Event, instanceId: string, scope: FileTreeEventScope): boolean {
  if (scope === 'all') return true;
  const detail = (event as CustomEvent<{ instanceId?: unknown }>).detail;
  return detail?.instanceId === instanceId;
}
