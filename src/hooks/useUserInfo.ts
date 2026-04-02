'use client';

import { useState, useCallback, useEffect } from 'react';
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

  const doFetch = useCallback(() => {
    window.electronAPI?.auth?.getUserInfo?.()
      .then(async (user) => {
        if (user) {
          setUserInfo(await resolveAvatar(user));
        } else {
          setUserInfo(null);
        }
      })
      .catch(() => setUserInfo(null))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    doFetch();
  }, [doFetch]);

  const refresh = useCallback(() => {
    setLoading(true);
    doFetch();
  }, [doFetch]);

  return { userInfo, loading, refresh };
}
