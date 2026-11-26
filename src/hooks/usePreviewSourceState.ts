'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Keep viewer metadata scoped to the current session, file and revision. */
export function usePreviewSourceState(sessionId: string | undefined, filePath: string, revision: number) {
  const identity = JSON.stringify([sessionId, filePath, revision]);
  const [sequence, setSequence] = useState({ identity, value: 0 });
  const current = sequence.identity === identity ? sequence : { identity, value: sequence.value + 1 };
  if (current !== sequence) setSequence(current);
  const key = `${current.value}:${identity}`;
  const keyRef = useRef(key);
  useLayoutEffect(() => { keyRef.current = key; }, [key]);
  const [editableKey, setEditableKey] = useState<string | null>(null);
  const [textState, setTextState] = useState<{ key: string; text: string } | null>(null);
  const [languageState, setLanguageState] = useState<{ key: string; language: string } | null>(null);
  const onEditableChange = useCallback((editable: boolean) => { if (keyRef.current === key) setEditableKey(editable ? key : null); }, [key]);
  const onTextChange = useCallback((text: string | undefined) => { if (keyRef.current === key) setTextState(text === undefined ? null : { key, text }); }, [key]);
  const onLanguageChange = useCallback((language: string | undefined) => { if (keyRef.current === key) setLanguageState(language ? { key, language } : null); }, [key]);
  return {
    editable: editableKey === key,
    text: textState?.key === key ? textState.text : undefined,
    language: languageState?.key === key ? languageState.language : undefined,
    onEditableChange, onTextChange, onLanguageChange,
  };
}
