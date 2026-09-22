export const SIDEBAR_STATE_KEY = 'sidebar_navigation_state';
export const LAST_ACTIVE_SESSION_KEY = 'last_active_session_id';

export interface SidebarNavigationState {
  collapsedProjects: string[];
  expandedProjects: string[];
  sectionCollapsed: Record<string, boolean>;
}

export function parseSidebarNavigationState(raw: string | undefined): SidebarNavigationState | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw);
    if (!value || !Array.isArray(value.collapsedProjects)
      || !value.collapsedProjects.every((item: unknown) => typeof item === 'string')
      || !Array.isArray(value.expandedProjects)
      || !value.expandedProjects.every((item: unknown) => typeof item === 'string')
      || !value.sectionCollapsed || typeof value.sectionCollapsed !== 'object'
      || Array.isArray(value.sectionCollapsed)
      || !Object.values(value.sectionCollapsed).every((item) => typeof item === 'boolean')) return undefined;
    return value;
  } catch {
    return undefined;
  }
}

export function getSessionRestorePath(session: { id: string; status: string; hidden?: boolean | number } | undefined): string {
  return session && session.status === 'active' && !session.hidden
    ? `/chat/${encodeURIComponent(session.id)}`
    : '/chat';
}
