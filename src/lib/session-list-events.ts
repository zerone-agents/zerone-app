export function notifySessionListChanged(target?: EventTarget): void {
  const eventTarget = target ?? (typeof window === 'undefined' ? undefined : window);
  eventTarget?.dispatchEvent(new Event('session-updated'));
}

export function notifySessionCreated(workingDirectory?: string, target?: EventTarget): void {
  const eventTarget = target ?? (typeof window === 'undefined' ? undefined : window);
  eventTarget?.dispatchEvent(new CustomEvent('session-created', { detail: { workingDirectory } }));
}

export function notifySessionArchived(sessionId: string, target?: EventTarget): void {
  const eventTarget = target ?? (typeof window === 'undefined' ? undefined : window);
  eventTarget?.dispatchEvent(new CustomEvent('session-archived', { detail: { sessionId } }));
}

export function subscribeToSessionArchived(
  listener: (sessionId: string) => void,
  target?: EventTarget,
): () => void {
  const eventTarget = target ?? (typeof window === 'undefined' ? undefined : window);
  if (!eventTarget) return () => {};

  const handleArchived = (event: Event) => {
    const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
    if (detail?.sessionId) listener(detail.sessionId);
  };
  eventTarget.addEventListener('session-archived', handleArchived);
  return () => eventTarget.removeEventListener('session-archived', handleArchived);
}
