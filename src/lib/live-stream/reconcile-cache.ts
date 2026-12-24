import type { ChatSession, Message, MessagesResponse } from '@/types';
import { acknowledgePendingUserMessages, getPendingUserMessages, getSessionCache, setSessionCache } from '../session-cache';
import { MESSAGE_PAGE_SIZE } from '../constants';
import { parseMessageFiles } from '../message-attachments';
import { isPersistedProof, isRecord } from './control-validation';
import type { PersistedProof, StreamIdentity } from './protocol';

function attachmentEcho(text: string): { text: string; imageCount: number } | undefined {
  if (text.split('<!--files:').length !== 2) return undefined;
  const parsed = parseMessageFiles(text);
  // Attachment IDs survive upload, filename normalization and image resizing.
  // Without them, matching only a filename could acknowledge a different send.
  if (!parsed.files.length || !parsed.files.every(file => isRecord(file)
    && typeof file.id === 'string' && file.id.length > 0
    && typeof file.name === 'string' && typeof file.type === 'string')) return undefined;
  return {
    text: `<!--files:${JSON.stringify(parsed.files.map(file => ({ id: file.id })))}-->${parsed.text}`,
    imageCount: parsed.files.filter(file => file.type.startsWith('image/')).length,
  };
}

function isInlineImage(block: unknown): boolean {
  return isRecord(block) && block.type === 'image' && isRecord(block.source)
    && block.source.type === 'base64' && typeof block.source.data === 'string'
    && typeof block.source.media_type === 'string' && block.source.media_type.startsWith('image/');
}

function userEchoKey(content: string): string {
  const textKey = (text: string) => `text:${attachmentEcho(text)?.text ?? text}`;
  try {
    const blocks: unknown = JSON.parse(content);
    if (!Array.isArray(blocks)) return textKey(content);
    const textBlocks = blocks.filter(block => isRecord(block) && block.type === 'text' && typeof block.text === 'string');
    const attachment = textBlocks.length === 1 ? attachmentEcho(textBlocks[0].text) : undefined;
    const imageCount = blocks.filter(isInlineImage).length;
    // The SDK stores resized image blocks alongside the same attachment list
    // shown by the UI. Ignore only that fully corroborated transport shape.
    const omitImages = imageCount > 0 && attachment?.imageCount === imageCount
      && blocks.length === imageCount + 1;
    const normalizedBlocks = blocks.filter(block => !omitImages || !isInlineImage(block)).map(block => {
      if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') return block;
      return { ...block, text: attachmentEcho(block.text)?.text ?? block.text };
    });
    if (normalizedBlocks.length === 1) {
      const block = normalizedBlocks[0];
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
        return `text:${block.text}`;
      }
    }
    return `blocks:${JSON.stringify(normalizedBlocks)}`;
  } catch {
    return textKey(content);
  }
}

/** Only the pending UI's exact skill badge + text shape has a body-only echo. */
function skillBadgeEchoKey(content: string): string | undefined {
  try {
    const blocks: unknown = JSON.parse(content);
    if (!Array.isArray(blocks) || blocks.length !== 2) return undefined;
    const [badge, body] = blocks;
    if (!isRecord(badge) || badge.type !== 'skill' || typeof badge.name !== 'string' || !badge.name.trim()
      || Object.keys(badge).length !== 2
      || !isRecord(body) || body.type !== 'text' || typeof body.text !== 'string'
      || Object.keys(body).length !== 2) return undefined;
    return userEchoKey(JSON.stringify([body]));
  } catch {
    return undefined;
  }
}

function isCompactCommand(message: Message): boolean {
  return message.sdk_message_id?.startsWith('compact-command:') === true;
}

/** SDK revisions change record IDs but not the logical input on this branch. */
function inputKey(message: Message): string | undefined {
  const source = message.sources?.[0];
  if (message.role !== 'user' || !source || message.id.startsWith('temp-')) return;
  return JSON.stringify([message.session_id, source.sessionId, source.branchId, source.messageId]);
}

/** A grouped projection supersedes only records it can identify completely. */
function reconcileProjections(previous: Message[], incoming: Message[]): { previous: Message[]; incoming: Message[] } {
  const sourceKey = (source: NonNullable<Message['sources']>[number]) => JSON.stringify([
    'sdk', source.sessionId, source.branchId, source.messageId, source.recordId,
  ]);
  const identityCache = new Map<Message, Set<string>>();
  const identities = (message: Message): Set<string> => {
    const cached = identityCache.get(message);
    if (cached) return cached;
    if (message.role !== 'assistant' || message.id.startsWith('temp-')) {
      const empty = new Set<string>();
      identityCache.set(message, empty);
      return empty;
    }
    // Older caches stored failed compaction as an unsourced event row. Its own
    // durable ID can still be matched without fabricating an SDK source.
    const events = message.runtimeEventIds ?? (!message.sources?.length && message.id.startsWith('event:') ? [message.id] : []);
    const keys = new Set([
      ...(message.sources ?? []).map(sourceKey),
      ...events.map(id => JSON.stringify(['runtime', id])),
    ]);
    identityCache.set(message, keys);
    return keys;
  };
  const groupsIn = (messages: Message[]) => messages.map(message => ({ message, sources: identities(message) }))
    .filter(group => group.sources.size > 1);
  const covers = (group: ReturnType<typeof groupsIn>[number], message: Message) =>
    group.message.session_id === message.session_id
    && identities(message).size > 0
    && [...identities(message)].every(source => group.sources.has(source));
  const cachedGroups = groupsIn(previous);
  // A late partial page must not reintroduce rows already represented by a
  // larger cached group. Equal coverage still favors the incoming projection.
  const authoritative = incoming.filter(message => !cachedGroups.some(group =>
    group.sources.size > identities(message).size && covers(group, message)));
  const incomingGroups = groupsIn(authoritative);
  const anchored = previous.map(message => {
    const replacement = incomingGroups.find(group => covers(group, message));
    // Replacing in place supplies an order anchor even when the newer group ID
    // changed and a partial incoming page contains no other overlapping row.
    return replacement?.message ?? message;
  });
  return { previous: anchored, incoming: authoritative };
}

/** Keep authoritative overlap order without moving older cached pages to the end. */
function mergeMessageOrder(previous: Message[], incoming: Message[]): Message[] {
  const authoritative = new Map(incoming.map(message => [message.id, message]));
  const previousById = new Map(previous.map(message => [message.id, message]));
  const prefix: Message[] = [];
  const beforeAnchor = new Map<string, Message[]>();
  let gap: Message[] = [];
  let anchored = false;
  for (const message of previousById.values()) {
    if (!authoritative.has(message.id)) {
      gap.push(message);
      continue;
    }
    if (anchored) beforeAnchor.set(message.id, gap);
    else prefix.push(...gap);
    gap = [];
    anchored = true;
  }
  if (!anchored) prefix.push(...gap);
  const merged = [...prefix];
  for (const message of authoritative.values()) {
    merged.push(...(beforeAnchor.get(message.id) ?? []), message);
  }
  if (anchored) merged.push(...gap);
  return merged;
}

/** Merge by durable identity; preserve newer optimistic messages while replacing matched user echoes. */
export function mergeLiveMessages(
  previous: Message[], incoming: Message[],
  options: { matchCachedUserEchoes?: boolean; matchUserEchoes?: boolean } = {},
): Message[] {
  const previousIds = new Set(previous.map(message => message.id));
  const incomingIds = new Set(incoming.map(message => message.id));
  // Both local copies and SDK checkpoints identify a specific send. Never
  // consume a later identical retry as a text echo of that same record.
  const acknowledged = new Map<string, string>();
  for (const message of [...previous, ...incoming]) {
    const id = message._clientMessageId ?? message._recoveredInput?.clientMessageId;
    if (message.role === 'user' && id) acknowledged.set(id, message.session_id);
  }
  const lastPreviousAssistant = previous.findLastIndex(message => message.role === 'assistant');
  const echoes = [
    ...incoming.filter(message => message.role === 'user' && !previousIds.has(message.id)),
    ...(options.matchCachedUserEchoes === false ? [] : previous.slice(lastPreviousAssistant + 1).filter(message =>
      message.role === 'user'
      && !message.id.startsWith('temp-')
      && incomingIds.has(message.id),
    )),
  ];
  const inputs = new Map(incoming.map(message => [inputKey(message), message]));
  const remaining = previous.filter(message => {
    if (!message.id.startsWith('temp-') || message.role !== 'user') return true;
    if (acknowledged.get(message.id) === message.session_id) return false;
    if (isCompactCommand(message)) {
      // Commands can repeat verbatim. Their stable request identity is the
      // acknowledgement, even when the localized display text has changed.
      return !incoming.some(echo => echo.role === 'user' && !echo.id.startsWith('temp-')
        && echo.session_id === message.session_id && echo.sdk_message_id === message.sdk_message_id);
    }
    if (options.matchUserEchoes === false) return true;
    const matchEcho = (key: string) => echoes.findIndex(echo => !echo._clientMessageId && !echo._recoveredInput && !isCompactCommand(echo)
      && !message._optimisticBaselineUserIds?.includes(echo.id)
      && userEchoKey(echo.content) === key);
    let index = matchEcho(userEchoKey(message.content));
    if (index < 0) {
      // Skills are request guidance, not SDK user content. Never strip blocks
      // from authoritative records or arbitrary user-authored JSON to match.
      const bodyKey = skillBadgeEchoKey(message.content);
      if (bodyKey !== undefined) index = matchEcho(bodyKey);
    }
    if (index < 0) return true;
    echoes.splice(index, 1); return false;
  }).map(message => {
    const key = inputKey(message);
    return key ? inputs.get(key) ?? message : message;
  });
  // Establish one stable order before sorting. Equal commit timestamps must not
  // leave a newly discovered compact card after an already-cached final reply.
  const projections = reconcileProjections(remaining, incoming);
  return mergeMessageOrder(projections.previous, projections.incoming).sort((a, b) => {
    if (typeof a._rowid === 'number' && typeof b._rowid === 'number') return a._rowid - b._rowid;
    if (a.id.startsWith('temp-') !== b.id.startsWith('temp-')) return a.id.startsWith('temp-') ? 1 : -1;
    return a.created_at.localeCompare(b.created_at);
  });
}

export async function reconcileGenerationCache(proof: PersistedProof, signal: AbortSignal): Promise<PersistedProof> {
  const sessionUrl = `/api/chat/sessions/${encodeURIComponent(proof.sessionId)}`;
  const response = await fetch(`${sessionUrl}/messages?generationId=${encodeURIComponent(proof.generationId)}&commitToken=${encodeURIComponent(proof.commitToken)}`, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Generation messages unavailable');
  const result: unknown = await response.json();
  if (!isRecord(result) || !isPersistedProof(result.proof) || result.proof.sessionId !== proof.sessionId
    || result.proof.generationId !== proof.generationId || result.proof.commitToken !== proof.commitToken
    || result.proof.committedThroughSeq !== proof.committedThroughSeq || !Array.isArray(result.messages)
    || !result.messages.every(message => isRecord(message) && typeof message.id === 'string' && message.session_id === proof.sessionId
      && ['user', 'assistant', 'error'].includes(String(message.role)) && typeof message.content === 'string' && typeof message.created_at === 'string')) {
    throw new Error('Invalid generation persistence proof');
  }
  await refreshSessionHistory(proof.sessionId, signal, { exact: result.messages as Message[] });
  return result.proof;
}

export function refreshInterruptedInput(identity: StreamIdentity, clientMessageId: string, pending: Message | undefined, signal: AbortSignal): Promise<boolean> {
  return refreshSessionHistory(identity.sessionId, signal, { generationId: identity.generationId, clientMessageId, pending });
}

async function refreshSessionHistory(
  sessionId: string, signal: AbortSignal, source: { exact: Message[] } | { generationId: string; clientMessageId: string; pending?: Message },
): Promise<boolean> {
  // Navigation can acknowledge the send before this read starts. If that
  // checkpoint disappears while waiting, rollback has invalidated this page.
  const checkpointed = 'clientMessageId' in source && !source.pending
    && getSessionCache(sessionId)?.messages.some(m => m._clientMessageId === source.clientMessageId);
  const sessionUrl = `/api/chat/sessions/${encodeURIComponent(sessionId)}`;
  const pageResponse = await fetch(`${sessionUrl}/messages?limit=${MESSAGE_PAGE_SIZE}`, { signal, cache: 'no-store' });
  if (!pageResponse.ok) throw new Error('Session history unavailable');
  const page = await pageResponse.json() as MessagesResponse;
  if (!Array.isArray(page.messages)) throw new Error('Invalid session history');
  let existing = getSessionCache(sessionId);
  let session: ChatSession | undefined;
  if (!existing) {
    const sessionResponse = await fetch(sessionUrl, { signal, cache: 'no-store' });
    if (!sessionResponse.ok) throw new Error('Session metadata unavailable');
    session = (await sessionResponse.json() as { session?: ChatSession }).session;
    if (!session || session.id !== sessionId) throw new Error('Invalid session metadata');
  }
  if (signal.aborted) throw new Error('Reconciliation cancelled');
  // Re-read after awaiting: another generation or the page loader may have updated the cache.
  existing = getSessionCache(sessionId) ?? existing;
  if ('clientMessageId' in source) {
    const matches = (m: Message) => m.session_id === sessionId && m.role === 'user' && (
      m._clientMessageId === source.clientMessageId ||
      (m.id === `recovery:${source.generationId}` && m._recoveredInput?.clientMessageId === source.clientMessageId));
    // A local recovery is already terminal. Early SDK checkpoints, however,
    // may still need the error that was recorded after the first history read.
    if (checkpointed || (source.pending && !getPendingUserMessages(sessionId).includes(source.pending))) {
      const acknowledged = existing?.messages.find(matches);
      if (!acknowledged || acknowledged._recoveredInput) return !!acknowledged;
    }
    if (!page.messages.some(matches)) return false;
  }
  const info = existing?.sessionInfo ?? {
    title: session!.title, model: session!.model || '', modelSelectionId: session!.model_selection_id || '',
    effort: session!.effort || '', providerId: session!.provider_id || '', workspaceDirectory: session!.workspace_directory || '',
    workingDirectory: session!.working_directory || '', permissionProfile: session!.permission_profile || 'default',
    agentId: session!.agent_id || '', isUserBound: session!.is_user_bound || false,
  };
  // The page can already include a newer revision than a late generation proof.
  const currentInputs = new Set(page.messages.map(inputKey));
  const merged = 'exact' in source
    ? mergeSessionHistory(sessionId, existing?.messages ?? [], mergeLiveMessages(page.messages, source.exact.filter(message => {
      const key = inputKey(message);
      return !key || !currentInputs.has(key);
    })))
    : mergeSessionHistory(sessionId, existing?.messages ?? [], page.messages, { matchUserEchoes: false });
  setSessionCache(sessionId, { sessionInfo: info, hasMore: existing?.hasMore ?? page.hasMore ?? false,
    messages: merged.messages, cachedAt: Date.now() });
  acknowledgePendingUserMessages(sessionId, merged.acknowledgedPendingIds);
  return true;
}

/** Include sends even when rollback/eviction removed the history cache. */
export function mergeSessionHistory(
  sessionId: string, previous: Message[], incoming: Message[],
  options: { matchCachedUserEchoes?: boolean; matchUserEchoes?: boolean } = {},
): { messages: Message[]; acknowledgedPendingIds: string[] } {
  const pending = getPendingUserMessages(sessionId);
  const previousById = new Map(previous.map(message => [message.id, message]));
  for (const message of pending) previousById.set(message.id, message);
  const messages = mergeLiveMessages([...previousById.values()], incoming, options);
  const retained = new Set(messages.map(message => message.id));
  // An old/partial page without a durable echo or recovery leaves the ID intact.
  return { messages, acknowledgedPendingIds: pending.filter(message => !retained.has(message.id)).map(message => message.id) };
}
