'use client';

import { useState, useCallback, useEffect } from 'react';
import type { UserInfo } from '@/types';
import { isWebMode, getUserInfo as getWebUserInfo, fetchAvatar as webFetchAvatar } from '@/lib/web-auth';

async function resolveAvatar(user: UserInfo): Promise<UserInfo> {
  if (user?.avatar) {
    if (isWebMode) {
      const dataUrl = await webFetchAvatar(user.avatar);
      if (dataUrl) {
        return { ...user, avatar: dataUrl };
      }
    } else {
      const dataUrl = await window.electronAPI?.auth?.fetchAvatar?.(user.avatar);
      if (dataUrl) {
        return { ...user, avatar: dataUrl };
      }
    }
  }
  return user;
}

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
      if (isWebMode) {
        const user = await getWebUserInfo();
        if (!cancelled) {
          if (user) {
            setUserInfo(await resolveAvatar(user));
          } else {
            setUserInfo(null);
          }
          setLoading(false);
        }
        return;
      }

      try {
        const user = await window.electronAPI?.auth?.getUserInfo?.();
        if (!cancelled) {
          if (user) {
            setUserInfo(await resolveAvatar(user));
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
