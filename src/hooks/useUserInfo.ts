'use client';

import { useState, useEffect, useCallback } from 'react';
import type { UserInfo } from '@/types';

async function resolveAvatar(user: UserInfo): Promise<UserInfo> {
  if (user?.avatar) {
    const dataUrl = await window.electronAPI?.auth?.fetchAvatar?.(user.avatar);
    if (dataUrl) {
      return { ...user, avatar: dataUrl };
    }
  }
  return user;
}

export function useUserInfo(): { userInfo: UserInfo | null; loading: boolean; refresh: () => void } {
  const [userInfo, setUserInfo] = useState<UserInfo | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const user = await window.electronAPI?.auth?.getUserInfo?.();
      if (user) {
        setUserInfo(await resolveAvatar(user));
      } else {
        setUserInfo(null);
      }
    } catch {
      setUserInfo(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { userInfo, loading, refresh };
}
