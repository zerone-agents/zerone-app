'use client';

import { useState, useEffect } from 'react';
import type { UserInfo } from '@/types';

export function useUserInfo(): { userInfo: UserInfo | null; loading: boolean } {
  const [userInfo, setUserInfo] = useState<UserInfo | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    window.electronAPI?.auth?.getUserInfo?.().then((user) => {
      setUserInfo(user);
      setLoading(false);
    }).catch(() => {
      setLoading(false);
    });
  }, []);

  return { userInfo, loading };
}
