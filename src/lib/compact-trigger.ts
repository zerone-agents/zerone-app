import { startRegisteredStream } from './stream-session-manager';

export async function triggerCompact(sessionId: string, displayMessage?: string, clientMessageId?: string): Promise<boolean> {
  return startRegisteredStream(
    sessionId,
    'Compressing context...',
    (signal) => fetch('/api/chat/compact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, displayMessage, clientMessageId }),
      signal,
    }),
  );
}
