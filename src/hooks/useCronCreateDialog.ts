'use client';

import { useCallback, useMemo, useState } from 'react';

/** Scope create-dialog open state to the exact account context token. */
export function useCronCreateDialog(accountContextKey: string) {
  const contextToken = useMemo(() => ({ key: accountContextKey }), [accountContextKey]);
  const [dialogContext, setDialogContext] = useState<object | null>(null);
  const open = dialogContext === contextToken;
  const onOpenChange = useCallback((nextOpen: boolean) => {
    setDialogContext(nextOpen ? contextToken : null);
  }, [contextToken]);
  return { open, onOpenChange };
}
