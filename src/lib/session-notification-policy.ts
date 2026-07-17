export function shouldEnqueueInAppNotification(sessionId: string, activeSessionId: string): boolean {
  return sessionId !== activeSessionId;
}
