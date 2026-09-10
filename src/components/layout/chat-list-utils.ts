import { parseDBDate } from "@/lib/utils";
import type { ChatSession } from "@/types";
import type { TranslationKey } from "@/i18n";

const COLLAPSED_PROJECTS_KEY = "zerone:collapsed-projects";
export const COLLAPSED_INITIALIZED_KEY = "zerone:collapsed-initialized";

export function loadCollapsedProjects(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(COLLAPSED_PROJECTS_KEY);
    if (raw) return new Set(JSON.parse(raw));
  } catch {
    // ignore
  }
  return new Set();
}

export function saveCollapsedProjects(collapsed: Set<string>) {
  localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify([...collapsed]));
}

export interface ProjectGroup {
  workingDirectory: string;
  displayName: string;
  sessions: ChatSession[];
  latestUpdatedAt: number;
}

export function updateSessionTitleInList(
  sessions: ChatSession[],
  sessionId: string,
  title: string,
): ChatSession[] {
  return sessions.map((session) => (
    session.id === sessionId ? { ...session, title } : session
  ));
}

export function getArchiveDestination(sessionId: string, sessions: ChatSession[]): string {
  const archivedSession = sessions.find((session) => session.id === sessionId);
  if (!archivedSession) return '/chat';

  const projectKey = archivedSession.working_directory || '__no_project';
  const nextSession = sessions
    .filter((session) => session.id !== sessionId && (session.working_directory || '__no_project') === projectKey)
    .sort((a, b) => parseDBDate(b.updated_at).getTime() - parseDBDate(a.updated_at).getTime())[0];

  return nextSession ? `/chat/${nextSession.id}` : '/chat';
}

export function groupSessionsByProject(
  sessions: ChatSession[],
  t: (key: TranslationKey, params?: Record<string, string | number>) => string
): ProjectGroup[] {
  const map = new Map<string, ChatSession[]>();
  for (const session of sessions) {
    // Group by working_directory if it exists (regardless of is_user_bound), otherwise group all non-bound sessions together
    const key = session.working_directory || "__no_project";
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(session);
  }

  const groups: ProjectGroup[] = [];
  for (const [wd, groupSessions] of map) {
    // Sort sessions within group by updated_at DESC
    groupSessions.sort(
      (a, b) =>
        parseDBDate(b.updated_at).getTime() - parseDBDate(a.updated_at).getTime()
    );
    
    let displayName: string;
    if (wd === "__no_project") {
      displayName = t('chatList.noProject');
    } else if (wd === "") {
      displayName = t('chatList.noProject');
    } else {
      displayName = groupSessions[0]?.project_name || wd.split("/").pop() || wd;
    }
    
    const latestUpdatedAt = parseDBDate(groupSessions[0].updated_at).getTime();
    groups.push({
      workingDirectory: wd,
      displayName,
      sessions: groupSessions,
      latestUpdatedAt,
    });
  }

  // Sort projects by display name, with the working directory as a stable tie-breaker.
  groups.sort((a, b) => (
    a.displayName.localeCompare(b.displayName)
    || a.workingDirectory.localeCompare(b.workingDirectory)
  ));
  return groups;
}

export function formatRelativeTime(dateStr: string, t: (key: TranslationKey, params?: Record<string, string | number>) => string): string {
  const date = parseDBDate(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);

  if (diffMin < 60) return t('chatList.minutesAgo', { n: diffMin });
  if (diffHr < 24) return t('chatList.hoursAgo', { n: diffHr });
  if (diffDay < 7) return t('chatList.daysAgo', { n: diffDay });
  const m = date.getMonth() + 1;
  const d = date.getDate();
  return `${m}/${d}`;
}
