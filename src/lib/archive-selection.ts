import type { ChatSession } from '@/types';

export function toggleArchiveSelection(selected: Set<string>, id: string): Set<string> {
  const updated = new Set(selected);

  if (updated.has(id)) {
    updated.delete(id);
  } else {
    updated.add(id);
  }

  return updated;
}

export function selectAllArchivedSessions(sessions: ChatSession[]): Set<string> {
  return new Set(sessions.map((session) => session.id));
}

export function reconcileArchivedSelection(selected: Set<string>, sessions: ChatSession[]): Set<string> {
  const archivedIds = new Set(sessions.map((session) => session.id));
  return new Set([...selected].filter((id) => archivedIds.has(id)));
}

export function reconcileBulkDeletion(selected: Set<string>, deleted: Set<string>): Set<string> {
  return new Set([...selected].filter((id) => !deleted.has(id)));
}
