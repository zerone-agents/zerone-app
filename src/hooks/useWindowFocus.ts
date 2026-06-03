'use client';

import { useState, useEffect } from 'react';

export function useWindowFocus(): boolean {
  const [isFocused, setIsFocused] = useState(() => {
    if (typeof window === 'undefined') return true;
    return document.hasFocus();
  });

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.window?.onFocusState) {
      return;
    }

    const unsubscribe = api.window.onFocusState((focused: boolean) => {
      setIsFocused(focused);
    });

    return unsubscribe;
  }, []);

  return isFocused;
}
