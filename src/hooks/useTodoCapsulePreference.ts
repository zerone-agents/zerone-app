'use client';

import { useCallback, useEffect, useState } from 'react';

export const TODO_DISPLAY_PREFERENCE_CHANGED_EVENT = 'todo-display-preference-changed';

export function useTodoCapsulePreference() {
  const [showTodoCapsule, setShowTodoCapsule] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/settings/app');
      if (!response.ok) return;
      const data = await response.json();
      setShowTodoCapsule(data.settings?.show_todo_capsule !== 'false');
    } catch {
      // The capsule is the default when settings cannot be read.
    }
  }, []);

  useEffect(() => {
    fetch('/api/settings/app')
      .then((response) => response.ok ? response.json() : null)
      .then((data) => setShowTodoCapsule(data?.settings?.show_todo_capsule !== 'false'))
      .catch(() => {});
    window.addEventListener(TODO_DISPLAY_PREFERENCE_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(TODO_DISPLAY_PREFERENCE_CHANGED_EVENT, refresh);
  }, [refresh]);

  return showTodoCapsule;
}
