'use client';

import { useState, useEffect } from 'react';
import type { UserInfo } from '@/types';

export function useUserInfo(): { userInfo: UserInfo | null; loading: boolean } {
  const [userInfo, setUserInfo] = useState<UserInfo | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    window.electronAPI?.auth?.getUserInfo?.().then(async (user) => {
      if (user?.avatar) {
        const dataUrl = await window.electronAPI?.auth?.fetchAvatar?.(user.avatar);
        if (dataUrl) {
          setUserInfo({ ...user, avatar: dataUrl });
        } else {
          setUserInfo(user);
        }
      } else {
        setUserInfo(user);
      }
      setLoading(false);
    }).catch(() => {
      setLoading(false);
    });
  }, []);

  return { userInfo, loading };
}
