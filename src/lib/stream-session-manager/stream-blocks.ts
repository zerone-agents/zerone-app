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
import { projectionKey, projectionTime, type ProjectionClock } from '../live-stream/projection-clock';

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
  isUserStopped: boolean;
  sendMessageFn: ((content: string, files?: FileAttachment[]) => void) | null;
  _emitRafId: number | null;
  isRetrying?: boolean;
}

/**
 * Platform-agnostic core of an active stream — the subset of fields that
 * block-manipulation functions need. `ActiveStream` satisfies this structurally,
 * and the server-side `ServerStreamState` does too, so both can be passed to
 * block-manipulation functions without coupling to renderer-specific timers or
 * emit machinery.
 */
export type StreamCore = {
  projectionClock?: ProjectionClock;
  streamingBlocksArray: StreamingBlock[];
  toolUsesArray: ToolUseInfo[];
  toolResultsArray: ToolResultInfo[];
  accumulatedText: string;
  accumulatedReasoning: string;
  toolOutputAccumulated: string;
  toolTimeoutInfo: { toolName: string; elapsedSeconds: number } | null;
  isIdleTimeout: boolean;
  sessionId: string;
};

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
    streamingBlocks: stream.streamingBlocksArray,
    toolUses: stream.toolUsesArray,
    toolResults: stream.toolResultsArray,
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
    isUserStopped: stream.snapshot.isUserStopped,
    pendingQuestions: stream.snapshot.pendingQuestions,
    lastUsage: stream.snapshot.lastUsage,
  };
}

export function applyUsage(stream: ActiveStream, usage: TokenUsage | null): void {
  stream.snapshot = { ...stream.snapshot, lastUsage: usage };
  emit(stream, 'snapshot-updated');
}

export function handleRetry(
  stream: ActiveStream,
  retry: { attempt: number; errorType: string; delayMs: number },
): void {
  const retryId = `retry-${stream.sessionId}`;
  stream.streamingBlocksArray = [
    ...stream.streamingBlocksArray.filter(
      (b) => b.id !== retryId && b.type !== 'text',
    ),
    { type: 'warning', id: retryId, content: '', retryAttempt: retry.attempt },
  ];
  stream.accumulatedText = '';
  stream.isRetrying = true;
}

export function clearRetryBannerIfAny(stream: ActiveStream): void {
  if (!stream.isRetrying) return;
  const retryId = `retry-${stream.sessionId}`;
  stream.streamingBlocksArray = stream.streamingBlocksArray.filter(
    (b) => b.id !== retryId,
  );
  stream.isRetrying = false;
}

export function emit(stream: ActiveStream, type: StreamEvent['type']) {
  if (type === 'snapshot-updated' && typeof requestAnimationFrame !== 'undefined') {
    if (stream._emitRafId !== null) return;
    stream._emitRafId = requestAnimationFrame(() => {
      stream._emitRafId = null;
      flushEmit(stream, 'snapshot-updated');
    });
    return;
  }
  if (stream._emitRafId !== null && typeof cancelAnimationFrame !== 'undefined') {
    cancelAnimationFrame(stream._emitRafId);
  }
  stream._emitRafId = null;
  flushEmit(stream, type);
}

function flushEmit(stream: ActiveStream, type: StreamEvent['type']) {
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
  if (stream._emitRafId !== null && typeof cancelAnimationFrame !== 'undefined') {
    cancelAnimationFrame(stream._emitRafId);
  }
  stream._emitRafId = null;
}

export function closeLastStreamingBlock(stream: StreamCore): void {
  const arr = stream.streamingBlocksArray;
  const lastIdx = arr.length - 1;
  if (lastIdx >= 0 && arr[lastIdx].isStreaming) {
    const last = arr[lastIdx];
    const closed: typeof last = { ...last, isStreaming: false };
    if (last._startedAt) {
      closed.durationMs = projectionTime(stream) - last._startedAt;
    }
    stream.streamingBlocksArray = [
      ...arr.slice(0, lastIdx),
      closed,
    ];
  }
}

export function updateOrAppendTextBlock(
  stream: StreamCore,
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
        id: `${type}-${projectionKey(stream)}`,
        content,
        isStreaming: true,
        _startedAt: projectionTime(stream),
      },
    ];
  }
}

export function insertToolUseBlock(stream: StreamCore, tool: ToolUseInfo): void {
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
  stream: StreamCore,
  pending: { tool_name: string; tool_use_id: string; parent_tool_use_id?: string; task_index?: number; task_description?: string },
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
      id: `tu-pending-${pending.tool_use_id}-${projectionKey(stream)}`,
      toolName: pending.tool_name,
      toolId: pending.tool_use_id,
      content: '',
      isStreaming: true,
      isPending: true,
    },
  ];
}

export function insertPendingChildToolUseBlock(
  stream: StreamCore,
  parentToolUseId: string,
  pending: { tool_name: string; tool_use_id: string; task_index?: number; task_description?: string },
): void {
  const taskIndex = pending.task_index;
  const taskDescription = pending.task_description;
  const children = getOrCreateChildren(stream, parentToolUseId);
  if (children.some(b => b.toolId === pending.tool_use_id && b.type === 'tool_use' && b.taskIndex === taskIndex)) return;
  // 找出同 task 子代理的最后一个块（仅在同 task 内部判断是否需要关闭流式块）
  const sameTaskChildren = children.filter(b => b.taskIndex === taskIndex);
  const lastChild = sameTaskChildren[sameTaskChildren.length - 1];
  const closed = lastChild?.isStreaming
    ? [...children.filter(b => b !== lastChild), { ...lastChild, isStreaming: false }]
    : children;
  updateParentChildren(stream, parentToolUseId, [...closed, {
    type: 'tool_use',
    id: `tu-pending-sub-${pending.tool_use_id}-${projectionKey(stream)}`,
    toolName: pending.tool_name,
    toolId: pending.tool_use_id,
    content: '',
    isStreaming: true,
    isPending: true,
    parentToolUseId,
    taskIndex,
    taskDescription,
  }]);
}

export function insertToolResultBlock(stream: StreamCore, result: ToolResultInfo): void {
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

export function markBlocksComplete(stream: StreamCore): void {
  stream.streamingBlocksArray = stream.streamingBlocksArray.map(b => ({
    ...b,
    isStreaming: false,
  }));
}

export function findParentBlock(stream: StreamCore, parentToolUseId: string): StreamingBlock | undefined {
  return stream.streamingBlocksArray.find(
    b => b.type === 'tool_use' && b.toolId === parentToolUseId
  );
}

export function getOrCreateChildren(stream: StreamCore, parentToolUseId: string): StreamingBlock[] {
  const parent = findParentBlock(stream, parentToolUseId);
  return parent?.children || [];
}

export function updateParentChildren(stream: StreamCore, parentToolUseId: string, children: StreamingBlock[]): void {
  const idx = stream.streamingBlocksArray.findIndex(
    b => b.type === 'tool_use' && b.toolId === parentToolUseId
  );
  if (idx === -1) return;
  const newBlocks = [...stream.streamingBlocksArray];
  newBlocks[idx] = { ...newBlocks[idx], children };
  stream.streamingBlocksArray = newBlocks;
}

export function updateOrAppendChildTextBlock(
  stream: StreamCore,
  parentToolUseId: string,
  type: 'text' | 'reasoning',
  content: string,
  taskIndex?: number,
  taskDescription?: string,
): void {
  const children = getOrCreateChildren(stream, parentToolUseId);
  // 仅在同 task 内查找最后一个 streaming text/reasoning 块
  const sameTaskChildren = children.filter(b => b.taskIndex === taskIndex);
  const lastChild = sameTaskChildren[sameTaskChildren.length - 1];
  if (lastChild?.type === type && lastChild.isStreaming) {
    // 找到它在 children 中的位置并替换
    const idx = children.indexOf(lastChild);
    const updated = [...children];
    updated[idx] = { ...lastChild, content };
    updateParentChildren(stream, parentToolUseId, updated);
  } else {
    if (lastChild?.isStreaming) {
      // 关闭同 task 内最后一个 streaming 块
      const idx = children.indexOf(lastChild);
      const before = children.slice(0, idx);
      const after = children.slice(idx + 1);
      const closed = { ...lastChild, isStreaming: false };
      updateParentChildren(stream, parentToolUseId, [
        ...before,
        closed,
        ...after,
        {
          type,
          id: `${type}-sub-${parentToolUseId}-${taskIndex ?? 'x'}-${projectionKey(stream)}`,
          content,
          isStreaming: true,
          _startedAt: projectionTime(stream),
          parentToolUseId,
          taskIndex,
          taskDescription,
        },
      ]);
    } else {
      updateParentChildren(stream, parentToolUseId, [...children, {
        type,
        id: `${type}-sub-${parentToolUseId}-${taskIndex ?? 'x'}-${projectionKey(stream)}`,
        content,
        isStreaming: true,
        _startedAt: projectionTime(stream),
        parentToolUseId,
        taskIndex,
        taskDescription,
      }]);
    }
  }
}

export function insertChildToolUseBlock(
  stream: StreamCore,
  parentToolUseId: string,
  tool: { id: string; name: string; input: unknown },
  taskIndex?: number,
  taskDescription?: string,
): void {
  const children = getOrCreateChildren(stream, parentToolUseId);
  // pending 块去重：仅在同 task 内匹配 pending
  const pendingIdx = children.findIndex(
    b => b.type === 'tool_use' && b.isPending && b.toolId === tool.id && b.taskIndex === taskIndex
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
  // 同 toolId + 同 task 已存在则跳过
  if (children.some(b => b.toolId === tool.id && b.type === 'tool_use' && b.taskIndex === taskIndex)) return;
  // 关闭同 task 内最后一个 streaming 块
  const sameTaskChildren = children.filter(b => b.taskIndex === taskIndex);
  const lastSameTask = sameTaskChildren[sameTaskChildren.length - 1];
  let nextChildren = children;
  if (lastSameTask?.isStreaming) {
    const idx = children.indexOf(lastSameTask);
    nextChildren = [...children];
    nextChildren[idx] = { ...lastSameTask, isStreaming: false };
  }
  updateParentChildren(stream, parentToolUseId, [...nextChildren, {
    type: 'tool_use',
    id: `tu-sub-${tool.id}-${projectionKey(stream)}`,
    toolName: tool.name,
    toolId: tool.id,
    content: JSON.stringify(tool.input),
    isStreaming: true,
    parentToolUseId,
    taskIndex,
    taskDescription,
  }]);
}

export function insertChildToolResultBlock(
  stream: StreamCore,
  parentToolUseId: string,
  result: { tool_use_id: string; content: string; is_error?: boolean; metadata?: unknown },
  taskIndex?: number,
): void {
  const children = getOrCreateChildren(stream, parentToolUseId);
  // 已有同 toolId + 同 task 的结果则跳过
  if (children.some(b => b.toolId === result.tool_use_id && b.type === 'tool_result' && b.taskIndex === taskIndex)) return;
  // 匹配同 task 内的 toolUse
  const toolUseIdx = children.findIndex(
    b => b.toolId === result.tool_use_id && b.type === 'tool_use' && b.taskIndex === taskIndex
  );
  // 回退：如果精确匹配失败，再用 toolId 单独匹配（兼容老 Task 工具未携带 taskIndex 的场景）
  const fallbackIdx = toolUseIdx === -1
    ? children.findIndex(b => b.toolId === result.tool_use_id && b.type === 'tool_use')
    : toolUseIdx;
  if (fallbackIdx === -1) return;
  const updated = [...children];
  updated[fallbackIdx] = { ...updated[fallbackIdx], isStreaming: false, isPending: false };
  updated.splice(fallbackIdx + 1, 0, {
    type: 'tool_result',
    id: `tr-sub-${result.tool_use_id}-${projectionKey(stream)}`,
    toolId: result.tool_use_id,
    content: result.content,
    isError: result.is_error,
    isStreaming: false,
    parentToolUseId,
    taskIndex,
    metadata: result.metadata,
  });
  updateParentChildren(stream, parentToolUseId, updated);
}

/**
 * 标记 (parentToolUseId, taskIndex) 对应的子代理已完成。
 *
 * 1. 关闭该 task 下所有仍在 streaming 的 block（避免「中间空窗期」误判状态）
 * 2. 追加一个 isDoneMarker block 作为持久完成信号
 *
 * 幂等：若该 task 已有 marker，直接返回。
 */
export function markChildTaskDone(
  stream: StreamCore,
  parentToolUseId: string,
  taskIndex: number | undefined,
  status: 'completed' | 'failed' | 'aborted',
  taskDescription?: string,
): void {
  const children = getOrCreateChildren(stream, parentToolUseId);
  // 幂等检查
  if (children.some(b => b.isDoneMarker && b.taskIndex === taskIndex)) return;
  // 关闭该 task 下所有 streaming block
  const closed = children.map(b =>
    (b.taskIndex === taskIndex || (b.taskIndex === undefined && taskIndex === undefined)) && b.isStreaming
      ? { ...b, isStreaming: false }
      : b
  );
  const markerId = `done-${parentToolUseId}-${taskIndex === undefined ? 'x' : taskIndex}-${projectionKey(stream)}`;
  updateParentChildren(stream, parentToolUseId, [...closed, {
    type: 'tool_result',
    id: markerId,
    toolId: markerId,
    content: '',
    isStreaming: false,
    isPending: false,
    isError: status === 'failed',
    parentToolUseId,
    taskIndex,
    taskDescription,
    isDoneMarker: true,
    subtaskStatus: status,
  }]);
}

export function updateOrCreateCompactBlock(
  stream: StreamCore,
  phase: string,
  text?: string,
  summary?: string,
  error?: string,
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
        updated.durationMs = projectionTime(stream) - existing._startedAt;
      }
    }
    if (phase === 'failed') {
      updated.isStreaming = false;
      updated.compactPhase = 'failed';
      updated.compactError = error || '';
      if (existing._startedAt) {
        updated.durationMs = projectionTime(stream) - existing._startedAt;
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
        id: `compact-${projectionKey(stream)}`,
        content: text || '',
        isStreaming: true,
        compactPhase: phase as 'start' | 'progress',
        _startedAt: projectionTime(stream),
      },
    ];
  } else if (phase === 'failed') {
    // A failure without a streaming predecessor (e.g. the generator threw
    // before yielding start) still needs a visible terminal block.
    if (stream.streamingBlocksArray.length > 0) {
      closeLastStreamingBlock(stream);
    }
    stream.streamingBlocksArray = [
      ...stream.streamingBlocksArray,
      {
        type: 'compact',
        id: `compact-${projectionKey(stream)}`,
        content: '',
        isStreaming: false,
        compactPhase: 'failed',
        compactError: error || '',
        _startedAt: projectionTime(stream),
      },
    ];
  }
}
