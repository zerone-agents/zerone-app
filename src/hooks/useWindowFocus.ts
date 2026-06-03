'use client';

import { useState, useEffect } from 'react';

export function useWindowFocus(): boolean {
  const [isFocused, setIsFocused] = useState(true);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.window?.onFocusState) {
      return;
    }

    setIsFocused(document.hasFocus());

    const unsubscribe = api.window.onFocusState((focused: boolean) => {
      setIsFocused(focused);
    });

    return unsubscribe;
  }, []);

  return isFocused;
}
