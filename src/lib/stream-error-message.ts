import type { Message } from '@/types';

export function makeStreamErrorMessage(
  sessionId: string,
  content: string,
  generationId: number,
): Message {
  return {
    id: `stream-error-local:${sessionId}:${generationId}`,
    session_id: sessionId,
    role: 'error',
    content,
    created_at: new Date().toISOString(),
  };
}

export function appendStreamErrorMessage(messages: Message[], error: Message): Message[] {
  return messages.some((message) => message.id === error.id)
    ? messages
    : [...messages, error];
}

export function reconcileStreamErrorMessage(
  messages: Message[],
  localId: string,
  saved: Message,
): Message[] {
  if (messages.some((message) => message.id === saved.id)) {
    return messages.filter((message) => message.id !== localId);
  }

  let replaced = false;
  const reconciled = messages.map((message) => {
    if (message.id !== localId) return message;
    replaced = true;
    return saved;
  });
  return replaced ? reconciled : [...reconciled, saved];
}
