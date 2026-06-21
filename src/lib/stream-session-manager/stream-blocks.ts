import type {
  ToolUseInfo,
  ToolResultInfo,
  StreamingBlock,
  SessionStreamSnapshot,
  StreamEvent,
  StreamEventListener,
  FileAttachment,
  TokenUsage,
} from '@/types';

export interface ActiveStream {
  sessionId: string;
  abortController: AbortController;
  snapshot: SessionStreamSnapshot;
  idleCheckTimer: ReturnType<typeof setInterval> | null;
  lastEventTime: number;
  gcTimer: ReturnType<typeof setTimeout> | null;
  accumulatedText: string;
  accumulatedReasoning: string;
  streamingBlocksArray: StreamingBlock[];
  toolUsesArray: ToolUseInfo[];
  toolResultsArray: ToolResultInfo[];
  toolOutputAccumulated: string;
  toolTimeoutInfo: { toolName: string; elapsedSeconds: number } | null;
  isIdleTimeout: boolean;
  sendMessageFn: ((content: string, files?: FileAttachment[]) => void) | null;
}

export interface StartStreamParams {
  sessionId: string;
  content: string;
  mode: string;
  model: string;
  providerId: string;
  files?: FileAttachment[];
  userPromptAppend?: string;
  pendingImageNotices?: string[];
  autoTrigger?: boolean;
  onModeChanged?: (mode: string) => void;
  sendMessageFn?: (content: string, files?: FileAttachment[]) => void;
  effort?: string;
  thinking?: { type: string; budgetTokens?: number };
  onInitMeta?: (meta: { tools?: unknown; skills?: unknown }) => void;
  onSkillsUpdated?: (data: { skills?: string[]; added?: string[]; removed?: string[] }) => void;
  displayOverride?: string;
}

export const STREAM_IDLE_TIMEOUT_MS = 3_600_000;
export const GC_DELAY_MS = 5 * 60 * 1000;

const GLOBAL_KEY = '__streamSessionManager__' as const;
const LISTENERS_KEY = '__streamSessionListeners__' as const;

export function getStreamsMap(): Map<string, ActiveStream> {
  if (!(globalThis as Record<string, unknown>)[GLOBAL_KEY]) {
    (globalThis as Record<string, unknown>)[GLOBAL_KEY] = new Map<string, ActiveStream>();
  }
  return (globalThis as Record<string, unknown>)[GLOBAL_KEY] as Map<string, ActiveStream>;
}

export function getListenersMap(): Map<string, Set<StreamEventListener>> {
  if (!(globalThis as Record<string, unknown>)[LISTENERS_KEY]) {
    (globalThis as Record<string, unknown>)[LISTENERS_KEY] = new Map<string, Set<StreamEventListener>>();
  }
  return (globalThis as Record<string, unknown>)[LISTENERS_KEY] as Map<string, Set<StreamEventListener>>;
}

export function buildSnapshot(stream: ActiveStream): SessionStreamSnapshot {
  return {
    sessionId: stream.sessionId,
    phase: stream.snapshot.phase,
    streamingContent: stream.accumulatedText,
    streamingReasoning: stream.accumulatedReasoning,
    streamingBlocks: [...stream.streamingBlocksArray],
    toolUses: [...stream.toolUsesArray],
    toolResults: [...stream.toolResultsArray],
    streamingToolOutput: stream.toolOutputAccumulated,
    statusText: stream.snapshot.statusText,
    pendingPermission: stream.snapshot.pendingPermission,
    permissionResolved: stream.snapshot.permissionResolved,
    startedAt: stream.snapshot.startedAt,
    completedAt: stream.snapshot.completedAt,
    error: stream.snapshot.error,
    errorCode: stream.snapshot.errorCode ?? null,
    errorParams: stream.snapshot.errorParams ?? null,
    finalMessageContent: stream.snapshot.finalMessageContent,
    pendingQuestions: stream.snapshot.pendingQuestions,
    lastUsage: stream.snapshot.lastUsage,
  };
}

export function applyUsage(stream: ActiveStream, usage: TokenUsage | null): void {
  stream.snapshot = { ...stream.snapshot, lastUsage: usage };
  emit(stream, 'snapshot-updated');
}

export function emit(stream: ActiveStream, type: StreamEvent['type']) {
  const snapshot = buildSnapshot(stream);
  stream.snapshot = snapshot;
  const event: StreamEvent = { type, sessionId: stream.sessionId, snapshot };
  const listeners = getListenersMap().get(stream.sessionId);
  if (listeners) {
    for (const listener of listeners) {
      try { listener(event); } catch (err) { console.warn('[stream] listener error:', err); }
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('stream-session-event', { detail: event }));
  }
}

export function scheduleGC(stream: ActiveStream) {
  if (stream.gcTimer) clearTimeout(stream.gcTimer);
  stream.gcTimer = setTimeout(() => {
    const map = getStreamsMap();
    const current = map.get(stream.sessionId);
    if (current === stream && current.snapshot.phase !== 'active') {
      map.delete(stream.sessionId);
    }
  }, GC_DELAY_MS);
}

export function cleanupTimers(stream: ActiveStream) {
  if (stream.idleCheckTimer) {
    clearInterval(stream.idleCheckTimer);
    stream.idleCheckTimer = null;
  }
  if (stream.gcTimer) {
    clearTimeout(stream.gcTimer);
    stream.gcTimer = null;
  }
}

export function closeLastStreamingBlock(stream: ActiveStream): void {
  const arr = stream.streamingBlocksArray;
  const lastIdx = arr.length - 1;
  if (lastIdx >= 0 && arr[lastIdx].isStreaming) {
    const last = arr[lastIdx];
    const closed: typeof last = { ...last, isStreaming: false };
    if (last._startedAt) {
      closed.durationMs = Date.now() - last._startedAt;
    }
    stream.streamingBlocksArray = [
      ...arr.slice(0, lastIdx),
      closed,
    ];
  }
}

export function updateOrAppendTextBlock(
  stream: ActiveStream,
  type: 'text' | 'reasoning',
  content: string
): void {
  const lastBlock = stream.streamingBlocksArray[stream.streamingBlocksArray.length - 1];
  if (lastBlock?.type === type && lastBlock.isStreaming) {
    stream.streamingBlocksArray = [
      ...stream.streamingBlocksArray.slice(0, -1),
      { ...lastBlock, content },
    ];
  } else {
    if (lastBlock?.isStreaming) closeLastStreamingBlock(stream);
    stream.streamingBlocksArray = [
      ...stream.streamingBlocksArray,
      {
        type,
        id: `${type}-${Date.now()}`,
        content,
        isStreaming: true,
        _startedAt: Date.now(),
      },
    ];
  }
}

export function insertToolUseBlock(stream: ActiveStream, tool: ToolUseInfo): void {
  const pendingIdx = stream.streamingBlocksArray.findIndex(
    b => b.type === 'tool_use' && b.isPending && b.toolId === tool.id
  );
  if (pendingIdx >= 0) {
    const newBlocks = [...stream.streamingBlocksArray];
    newBlocks[pendingIdx] = {
      ...newBlocks[pendingIdx],
      content: JSON.stringify(tool.input),
      isStreaming: true,
      isPending: false,
    };
    stream.streamingBlocksArray = newBlocks;
    return;
  }
  const hasSameToolId = stream.streamingBlocksArray.some(
    b => b.toolId === tool.id && b.type === 'tool_use'
  );
  if (hasSameToolId) return;
  closeLastStreamingBlock(stream);
  stream.streamingBlocksArray = [
    ...stream.streamingBlocksArray,
    {
      type: 'tool_use',
      id: `tu-${tool.id}-${stream.streamingBlocksArray.length}`,
      toolName: tool.name,
      toolId: tool.id,
      content: JSON.stringify(tool.input),
      isStreaming: true,
    },
  ];
}

export function insertPendingToolUseBlock(
  stream: ActiveStream,
  pending: { tool_name: string; tool_use_id: string; parent_tool_use_id?: string },
): void {
  if (pending.parent_tool_use_id) {
    insertPendingChildToolUseBlock(stream, pending.parent_tool_use_id, pending);
    return;
  }
  const exists = stream.streamingBlocksArray.some(
    b => b.type === 'tool_use' && b.toolId === pending.tool_use_id
  );
  if (exists) return;
  closeLastStreamingBlock(stream);
  stream.streamingBlocksArray = [
    ...stream.streamingBlocksArray,
    {
      type: 'tool_use',
      id: `tu-pending-${pending.tool_use_id}-${Date.now()}`,
      toolName: pending.tool_name,
      toolId: pending.tool_use_id,
      content: '',
      isStreaming: true,
      isPending: true,
    },
  ];
}

export function insertPendingChildToolUseBlock(
  stream: ActiveStream,
  parentToolUseId: string,
  pending: { tool_name: string; tool_use_id: string },
): void {
  const children = getOrCreateChildren(stream, parentToolUseId);
  if (children.some(b => b.toolId === pending.tool_use_id && b.type === 'tool_use')) return;
  const lastChild = children[children.length - 1];
  const closed = lastChild?.isStreaming
    ? [...children.slice(0, -1), { ...lastChild, isStreaming: false }]
    : children;
  updateParentChildren(stream, parentToolUseId, [...closed, {
    type: 'tool_use',
    id: `tu-pending-sub-${pending.tool_use_id}-${Date.now()}`,
    toolName: pending.tool_name,
    toolId: pending.tool_use_id,
    content: '',
    isStreaming: true,
    isPending: true,
    parentToolUseId,
  }]);
}

export function insertToolResultBlock(stream: ActiveStream, result: ToolResultInfo): void {
  const exists = stream.streamingBlocksArray.some(
    b => b.toolId === result.tool_use_id && b.type === 'tool_result'
  );
  if (exists) return;

  const toolUseIdx = stream.streamingBlocksArray.findIndex(
    b => b.toolId === result.tool_use_id && b.type === 'tool_use'
  );

  if (toolUseIdx !== -1) {
    const newBlocks = [...stream.streamingBlocksArray];
    newBlocks[toolUseIdx] = { ...newBlocks[toolUseIdx], isStreaming: false };
    newBlocks.splice(toolUseIdx + 1, 0, {
      type: 'tool_result',
      id: `tr-${result.tool_use_id}-${toolUseIdx}`,
      toolId: result.tool_use_id,
      content: result.content,
      isError: result.is_error,
      isStreaming: false,
      metadata: result.metadata,
    });
    stream.streamingBlocksArray = newBlocks;
  }
}

export function markBlocksComplete(stream: ActiveStream): void {
  stream.streamingBlocksArray = stream.streamingBlocksArray.map(b => ({
    ...b,
    isStreaming: false,
  }));
}

export function findParentBlock(stream: ActiveStream, parentToolUseId: string): StreamingBlock | undefined {
  return stream.streamingBlocksArray.find(
    b => b.type === 'tool_use' && b.toolId === parentToolUseId
  );
}

export function getOrCreateChildren(stream: ActiveStream, parentToolUseId: string): StreamingBlock[] {
  const parent = findParentBlock(stream, parentToolUseId);
  return parent?.children || [];
}

export function updateParentChildren(stream: ActiveStream, parentToolUseId: string, children: StreamingBlock[]): void {
  const idx = stream.streamingBlocksArray.findIndex(
    b => b.type === 'tool_use' && b.toolId === parentToolUseId
  );
  if (idx === -1) return;
  const newBlocks = [...stream.streamingBlocksArray];
  newBlocks[idx] = { ...newBlocks[idx], children };
  stream.streamingBlocksArray = newBlocks;
}

export function updateOrAppendChildTextBlock(
  stream: ActiveStream,
  parentToolUseId: string,
  type: 'text' | 'reasoning',
  content: string,
): void {
  const children = getOrCreateChildren(stream, parentToolUseId);
  const lastChild = children[children.length - 1];
  if (lastChild?.type === type && lastChild.isStreaming) {
    const updated = [...children];
    updated[updated.length - 1] = { ...lastChild, content };
    updateParentChildren(stream, parentToolUseId, updated);
  } else {
    if (lastChild?.isStreaming) {
      const updated = [...children];
      updated[updated.length - 1] = { ...lastChild, isStreaming: false };
      updateParentChildren(stream, parentToolUseId, [...updated, {
        type,
        id: `${type}-sub-${parentToolUseId}-${Date.now()}`,
        content,
        isStreaming: true,
        _startedAt: Date.now(),
        parentToolUseId,
      }]);
    } else {
      updateParentChildren(stream, parentToolUseId, [...children, {
        type,
        id: `${type}-sub-${parentToolUseId}-${Date.now()}`,
        content,
        isStreaming: true,
        _startedAt: Date.now(),
        parentToolUseId,
      }]);
    }
  }
}

export function insertChildToolUseBlock(
  stream: ActiveStream,
  parentToolUseId: string,
  tool: { id: string; name: string; input: unknown },
): void {
  const children = getOrCreateChildren(stream, parentToolUseId);
  const pendingIdx = children.findIndex(
    b => b.type === 'tool_use' && b.isPending && b.toolId === tool.id
  );
  if (pendingIdx >= 0) {
    const updated = [...children];
    updated[pendingIdx] = {
      ...updated[pendingIdx],
      content: JSON.stringify(tool.input),
      isStreaming: true,
      isPending: false,
    };
    updateParentChildren(stream, parentToolUseId, updated);
    return;
  }
  if (children.some(b => b.toolId === tool.id && b.type === 'tool_use')) return;
  const lastChild = children[children.length - 1];
  const closed = lastChild?.isStreaming
    ? [...children.slice(0, -1), { ...lastChild, isStreaming: false }]
    : children;
  updateParentChildren(stream, parentToolUseId, [...closed, {
    type: 'tool_use',
    id: `tu-sub-${tool.id}-${Date.now()}`,
    toolName: tool.name,
    toolId: tool.id,
    content: JSON.stringify(tool.input),
    isStreaming: true,
    parentToolUseId,
  }]);
}

export function insertChildToolResultBlock(
  stream: ActiveStream,
  parentToolUseId: string,
  result: { tool_use_id: string; content: string; is_error?: boolean; metadata?: unknown },
): void {
  const children = getOrCreateChildren(stream, parentToolUseId);
  if (children.some(b => b.toolId === result.tool_use_id && b.type === 'tool_result')) return;
  const toolUseIdx = children.findIndex(
    b => b.toolId === result.tool_use_id && b.type === 'tool_use'
  );
  if (toolUseIdx === -1) return;
  const updated = [...children];
  updated[toolUseIdx] = { ...updated[toolUseIdx], isStreaming: false, isPending: false };
  updated.splice(toolUseIdx + 1, 0, {
    type: 'tool_result',
    id: `tr-sub-${result.tool_use_id}-${Date.now()}`,
    toolId: result.tool_use_id,
    content: result.content,
    isError: result.is_error,
    isStreaming: false,
    parentToolUseId,
    metadata: result.metadata,
  });
  updateParentChildren(stream, parentToolUseId, updated);
}

export function updateOrCreateCompactBlock(
  stream: ActiveStream,
  phase: string,
  text?: string,
  summary?: string,
): void {
  const existingIdx = stream.streamingBlocksArray.findIndex(
    b => b.type === 'compact' && b.isStreaming
  );

  if (existingIdx !== -1) {
    const existing = stream.streamingBlocksArray[existingIdx];
    const updated = { ...existing };
    if (text) {
      updated.content = existing.content + text;
    }
    if (phase === 'end') {
      updated.isStreaming = false;
      updated.compactPhase = 'end';
      updated.compactSummary = summary || '';
      if (existing._startedAt) {
        updated.durationMs = Date.now() - existing._startedAt;
      }
    }
    const newBlocks = [...stream.streamingBlocksArray];
    newBlocks[existingIdx] = updated;
    stream.streamingBlocksArray = newBlocks;
  } else if (phase === 'start' || phase === 'progress') {
    if (stream.streamingBlocksArray.length > 0) {
      closeLastStreamingBlock(stream);
    }
    stream.streamingBlocksArray = [
      ...stream.streamingBlocksArray,
      {
        type: 'compact',
        id: `compact-${Date.now()}`,
        content: text || '',
        isStreaming: true,
        compactPhase: phase as 'start' | 'progress',
        _startedAt: Date.now(),
      },
    ];
  }
}
