'use client';

import { useState, useCallback, useEffect } from 'react';
import type { UserInfo } from '@/types';

export function useUserInfo(): { userInfo: UserInfo | null; loading: boolean; refresh: () => void } {
  const [userInfo, setUserInfo] = useState<UserInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  const refresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function fetchUserInfo() {
      try {
        const user = await window.electronAPI?.auth?.getUserInfo?.();
        if (!cancelled) {
          if (user) {
            setUserInfo(user);
          } else {
            setUserInfo(null);
          }
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setUserInfo(null);
          setLoading(false);
        }
      }
    }

    fetchUserInfo();

    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  return { userInfo, loading, refresh };
}
