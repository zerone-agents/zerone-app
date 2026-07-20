"use client";

import { useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { ThemeFamilyContext } from '@/lib/theme/context';
import { normalizeThemeFamilyId } from '@/lib/theme/normalize-family';
import type { ThemeFamilyMeta } from '@/lib/theme/types';

function getInitialFamily(): string {
  if (typeof document !== 'undefined') {
    return document.documentElement.dataset.themeFamily || 'default';
  }
  return 'default';
}

interface ThemeFamilyProviderProps {
  families: ThemeFamilyMeta[];
  children: ReactNode;
}

export function ThemeFamilyProvider({ families, children }: ThemeFamilyProviderProps) {
  const [rawFamily, setFamilyState] = useState(getInitialFamily);
  const mountedRef = useRef(false);

  const isValid = families.length === 0 || families.some((f) => f.id === rawFamily);
  const family = isValid ? rawFamily : 'default';

  useEffect(() => {
    if (family !== rawFamily) {
      document.documentElement.setAttribute('data-theme-family', family);
    }
  }, [family, rawFamily]);

  useEffect(() => {
    mountedRef.current = true;
    fetch('/api/settings/app')
      .then((res) => res.json())
      .then((data) => {
        const rawStored: string | undefined = data.settings?.theme_family;
        const stored = normalizeThemeFamilyId(rawStored);
        if (stored && families.some((f) => f.id === stored)) {
          setFamilyState(stored);
          document.documentElement.setAttribute('data-theme-family', stored);
          if (stored !== rawStored) {
            fetch('/api/settings/app', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ settings: { theme_family: stored } }),
            }).catch(() => {});

            try {
              window.electronAPI?.theme?.set({ themeFamily: stored });
            } catch { /* ignore */ }
          }
        }
      })
      .catch(() => {});
  }, [families]);

  const setFamily = useCallback((id: string) => {
    const familyId = normalizeThemeFamilyId(id) ?? 'default';
    setFamilyState(familyId);
    document.documentElement.setAttribute('data-theme-family', familyId);

    fetch('/api/settings/app', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { theme_family: familyId } }),
    }).catch(() => {});

    try {
      if (typeof window !== 'undefined' && window.electronAPI?.theme) {
        window.electronAPI.theme.set({ themeFamily: familyId });
      }
    } catch { /* ignore */ }
  }, []);

  return (
    <ThemeFamilyContext.Provider value={{ family, setFamily, families }}>
      {children}
    </ThemeFamilyContext.Provider>
  );
}
