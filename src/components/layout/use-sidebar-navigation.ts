'use client';

import { useEffect, useState } from 'react';
import { parseSidebarNavigationState, SIDEBAR_STATE_KEY } from '@/lib/navigation-state';
import { flushNavigationSettings, persistNavigationSettings } from '@/lib/navigation-state-client';
import { loadCollapsedProjects } from './chat-list-utils';

export function useSidebarNavigation() {
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(new Set());
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());
  const [sectionCollapsed, setSectionCollapsed] = useState<Record<string, boolean>>({});
  const [navigationReady, setNavigationReady] = useState(false);
  const [navigationWritable, setNavigationWritable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const restore = async () => {
      try {
        // A remount must not read ahead of a previous instance's queued save.
        await flushNavigationSettings();
        const response = await fetch('/api/settings/app');
        if (!response.ok) throw new Error('Failed to load navigation state');
        const data = await response.json();
        if (cancelled) return;
        const saved = parseSidebarNavigationState(data.settings?.[SIDEBAR_STATE_KEY]);
        if (saved) {
          setCollapsedProjects(new Set(saved.collapsedProjects));
          setExpandedProjects(new Set(saved.expandedProjects));
          setSectionCollapsed(saved.sectionCollapsed);
        } else {
          // One-time migration when this origin still has the old preferences.
          setCollapsedProjects(loadCollapsedProjects());
          try {
            const sections = JSON.parse(localStorage.getItem('zerone:section-collapsed') || '{}');
            if (sections && typeof sections === 'object' && !Array.isArray(sections)
              && Object.values(sections).every(value => typeof value === 'boolean')) {
              setSectionCollapsed(sections);
            }
          } catch { /* No usable legacy state. */ }
        }
        setNavigationWritable(true);
      } catch {
        // Keep the sidebar usable, but never overwrite saved state after a failed read.
      } finally {
        if (!cancelled) setNavigationReady(true);
      }
    };
    void restore();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!navigationWritable) return;
    void persistNavigationSettings({
      [SIDEBAR_STATE_KEY]: JSON.stringify({
        collapsedProjects: [...collapsedProjects],
        expandedProjects: [...expandedProjects],
        sectionCollapsed,
      }),
    }).catch(() => {});
  }, [collapsedProjects, expandedProjects, sectionCollapsed, navigationWritable]);

  return { collapsedProjects, setCollapsedProjects, expandedProjects, setExpandedProjects,
    sectionCollapsed, setSectionCollapsed, navigationReady };
}
