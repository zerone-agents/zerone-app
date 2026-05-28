/**
 * Stream Session Manager — client-side singleton that manages SSE streams
 * independently of React component lifecycle.
 *
 * When a user switches sessions, the old ChatView unmounts but the stream
 * continues running here. The new ChatView (or the same one re-mounted)
 * subscribes to get the current snapshot.
 *
 * Uses globalThis pattern (same as conversation-registry.ts) to survive
 * Next.js HMR without losing state.
 */

import { consumeSSEStream } from '@/hooks/useSSEStream';
import { showToast } from '@/hooks/useToast';
import type {
  ToolUseInfo,
  ToolResultInfo,
  StreamingBlock,
  SessionStreamSnapshot,
  StreamEvent,
  StreamEventListener,
  FileAttachment,
} from '@/types';

// ==========================================
// Internal types
// ==========================================

interface ActiveStream {
  sessionId: string;
  abortController: AbortController;
  snapshot: SessionStreamSnapshot;
  idleCheckTimer: ReturnType<typeof setInterval> | null;
  lastEventTime: number;
  gcTimer: ReturnType<typeof setTimeout> | null;
  // Mutable accumulators (snapshot gets new object refs on each emit)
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
  /** When true, backend skips saving user message and title update (assistant auto-trigger) */
  autoTrigger?: boolean;
  /** Called when SDK mode changes (e.g. plan → code) */
  onModeChanged?: (mode: string) => void;
  /** Reference to the outer sendMessage so tool-timeout auto-retry works */
  sendMessageFn?: (content: string, files?: FileAttachment[]) => void;
  /** SDK effort level (low/medium/high/max) — only sent when model supports it */
  effort?: string;
  /** SDK thinking config */
  thinking?: { type: string; budgetTokens?: number };
  /** Called when init status event provides metadata (tools, slash_commands, skills) */
  onInitMeta?: (meta: { tools?: unknown; slash_commands?: unknown; skills?: unknown }) => void;
  /** Called when skills list is updated after reload */
  onSkillsUpdated?: (data: { skills?: string[]; added?: string[]; removed?: string[] }) => void;
  /** Display-only content for user message (e.g. /skillName instead of expanded prompt) */
  displayOverride?: string;
}

// ==========================================
// Singleton via globalThis
// ==========================================

const GLOBAL_KEY = '__streamSessionManager__' as const;
const LISTENERS_KEY = '__streamSessionListeners__' as const;
const STREAM_IDLE_TIMEOUT_MS = 600_000;
const GC_DELAY_MS = 5 * 60 * 1000; // 5 minutes

function getStreamsMap(): Map<string, ActiveStream> {
  if (!(globalThis as Record<string, unknown>)[GLOBAL_KEY]) {
    (globalThis as Record<string, unknown>)[GLOBAL_KEY] = new Map<string, ActiveStream>();
  }
  return (globalThis as Record<string, unknown>)[GLOBAL_KEY] as Map<string, ActiveStream>;
}

/** Listener registry — persists independently of stream entries so GC doesn't orphan listeners */
function getListenersMap(): Map<string, Set<StreamEventListener>> {
  if (!(globalThis as Record<string, unknown>)[LISTENERS_KEY]) {
    (globalThis as Record<string, unknown>)[LISTENERS_KEY] = new Map<string, Set<StreamEventListener>>();
  }
  return (globalThis as Record<string, unknown>)[LISTENERS_KEY] as Map<string, Set<StreamEventListener>>;
}

// ==========================================
// Helpers
// ==========================================

function buildSnapshot(stream: ActiveStream): SessionStreamSnapshot {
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

function emit(stream: ActiveStream, type: StreamEvent['type']) {
  const snapshot = buildSnapshot(stream);
  stream.snapshot = snapshot; // store latest
  const event: StreamEvent = { type, sessionId: stream.sessionId, snapshot };
  const listeners = getListenersMap().get(stream.sessionId);
  if (listeners) {
    for (const listener of listeners) {
      try { listener(event); } catch { /* listener error */ }
    }
  }
  // Also dispatch window event for AppShell
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('stream-session-event', { detail: event }));
  }
}

function scheduleGC(stream: ActiveStream) {
  if (stream.gcTimer) clearTimeout(stream.gcTimer);
  stream.gcTimer = setTimeout(() => {
    const map = getStreamsMap();
    const current = map.get(stream.sessionId);
    if (current === stream && current.snapshot.phase !== 'active') {
      map.delete(stream.sessionId);
    }
  }, GC_DELAY_MS);
}

function cleanupTimers(stream: ActiveStream) {
  if (stream.idleCheckTimer) {
    clearInterval(stream.idleCheckTimer);
    stream.idleCheckTimer = null;
  }
  if (stream.gcTimer) {
    clearTimeout(stream.gcTimer);
    stream.gcTimer = null;
  }
}

function closeLastStreamingBlock(stream: ActiveStream): void {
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

function updateOrAppendTextBlock(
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

function insertToolUseBlock(stream: ActiveStream, tool: ToolUseInfo): void {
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

function insertPendingToolUseBlock(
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

function insertPendingChildToolUseBlock(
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

function insertToolResultBlock(stream: ActiveStream, result: ToolResultInfo): void {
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
    });
    stream.streamingBlocksArray = newBlocks;
  }
}

function markBlocksComplete(stream: ActiveStream): void {
  stream.streamingBlocksArray = stream.streamingBlocksArray.map(b => ({
    ...b,
    isStreaming: false,
  }));
}

function findParentBlock(stream: ActiveStream, parentToolUseId: string): StreamingBlock | undefined {
  return stream.streamingBlocksArray.find(
    b => b.type === 'tool_use' && b.toolId === parentToolUseId
  );
}

function getOrCreateChildren(stream: ActiveStream, parentToolUseId: string): StreamingBlock[] {
  const parent = findParentBlock(stream, parentToolUseId);
  return parent?.children || [];
}

function updateParentChildren(stream: ActiveStream, parentToolUseId: string, children: StreamingBlock[]): void {
  const idx = stream.streamingBlocksArray.findIndex(
    b => b.type === 'tool_use' && b.toolId === parentToolUseId
  );
  if (idx === -1) return;
  const newBlocks = [...stream.streamingBlocksArray];
  newBlocks[idx] = { ...newBlocks[idx], children };
  stream.streamingBlocksArray = newBlocks;
}

function updateOrAppendChildTextBlock(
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

function insertChildToolUseBlock(
  stream: ActiveStream,
  parentToolUseId: string,
  tool: { id: string; name: string; input: unknown },
): void {
  const children = getOrCreateChildren(stream, parentToolUseId);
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

function insertChildToolResultBlock(
  stream: ActiveStream,
  parentToolUseId: string,
  result: { tool_use_id: string; content: string; is_error?: boolean },
): void {
  const children = getOrCreateChildren(stream, parentToolUseId);
  if (children.some(b => b.toolId === result.tool_use_id && b.type === 'tool_result')) return;
  const toolUseIdx = children.findIndex(
    b => b.toolId === result.tool_use_id && b.type === 'tool_use'
  );
  if (toolUseIdx === -1) return;
  const updated = [...children];
  updated[toolUseIdx] = { ...updated[toolUseIdx], isStreaming: false };
  updated.splice(toolUseIdx + 1, 0, {
    type: 'tool_result',
    id: `tr-sub-${result.tool_use_id}-${Date.now()}`,
    toolId: result.tool_use_id,
    content: result.content,
    isError: result.is_error,
    isStreaming: false,
    parentToolUseId,
  });
  updateParentChildren(stream, parentToolUseId, updated);
}

function updateOrCreateCompactBlock(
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


// ==========================================
// Public API
// ==========================================

export function startStream(params: StartStreamParams): void {
  console.log('startStream')
  const map = getStreamsMap();
  const existing = map.get(params.sessionId);

  // If already streaming this session, abort old stream first
  if (existing && existing.snapshot.phase === 'active') {
    existing.abortController.abort();
    cleanupTimers(existing);
  }

  const abortController = new AbortController();

  const stream: ActiveStream = {
    sessionId: params.sessionId,
    abortController,
    snapshot: {
      sessionId: params.sessionId,
      phase: 'active',
      streamingContent: '',
      streamingReasoning: '',
      streamingBlocks: [],
      toolUses: [],
      toolResults: [],
      streamingToolOutput: '',
      statusText: undefined,
      pendingPermission: null,
      permissionResolved: null,
      startedAt: Date.now(),
      completedAt: null,
      error: null,
      errorCode: null,
      errorParams: null,
      finalMessageContent: null,
      pendingQuestions: [],
    },
    idleCheckTimer: null,
    lastEventTime: Date.now(),
    gcTimer: null,
    accumulatedText: '',
    accumulatedReasoning: '',
    streamingBlocksArray: [],
    toolUsesArray: [],
    toolResultsArray: [],
    toolOutputAccumulated: '',
    toolTimeoutInfo: null,
    isIdleTimeout: false,
    sendMessageFn: params.sendMessageFn ?? null,
  };

  map.set(params.sessionId, stream);
  emit(stream, 'phase-changed');

  // Run the stream in background (non-blocking)
  runStream(stream, params).catch(() => { });
}

async function runStream(stream: ActiveStream, params: StartStreamParams): Promise<void> {
  const markActive = () => { stream.lastEventTime = Date.now(); };

  // Idle timeout checker
  stream.idleCheckTimer = setInterval(() => {
    const elapsed = Date.now() - stream.lastEventTime;
    if (elapsed >= STREAM_IDLE_TIMEOUT_MS) {
      cleanupTimers(stream);
      stream.isIdleTimeout = true;
      stream.abortController.abort();
    }
  }, Math.min(STREAM_IDLE_TIMEOUT_MS / 2, 5_000));

  // Flush pending image notices
  let effectiveContent = params.content;
  if (params.pendingImageNotices && params.pendingImageNotices.length > 0) {
    const notices = params.pendingImageNotices.join('\n\n');
    effectiveContent = `${notices}\n\n---\n\n${params.content}`;
  }

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: params.sessionId,
        content: effectiveContent,
        mode: params.mode,
        model: params.model,
        provider_id: params.providerId,
        ...(params.files && params.files.length > 0 ? { files: params.files } : {}),
        ...(params.userPromptAppend ? { userPromptAppend: params.userPromptAppend } : {}),
        ...(params.autoTrigger ? { autoTrigger: true } : {}),
        ...(params.effort ? { effort: params.effort } : {}),
        ...(params.thinking ? { thinking: params.thinking } : {}),
        ...(params.displayOverride ? { displayOverride: params.displayOverride } : {}),
      }),
      signal: stream.abortController.signal,
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({ error: response.statusText }));
      if (err.code === 'SESSION_BUSY') {
        throw Object.assign(new Error(err.error), { code: 'SESSION_BUSY' });
      }
      throw new Error(err.error || `Failed to send message (${response.status})`);
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error('No response stream');

    let backendStopped = false;

    const result = await consumeSSEStream(reader, {
      onText: (accumulated, parentToolUseId) => {
        markActive();
        if (parentToolUseId) {
          updateOrAppendChildTextBlock(stream, parentToolUseId, 'text', accumulated);
        } else {
          stream.accumulatedText = accumulated;
          updateOrAppendTextBlock(stream, 'text', accumulated);
        }
        emit(stream, 'snapshot-updated');
      },
      onReasoning: (acc, parentToolUseId) => {
        markActive();
        if (parentToolUseId) {
          updateOrAppendChildTextBlock(stream, parentToolUseId, 'reasoning', acc);
        } else {
          stream.accumulatedReasoning = acc;
          updateOrAppendTextBlock(stream, 'reasoning', acc);
        }
        emit(stream, 'snapshot-updated');
      },
      onToolUse: (tool) => {
        markActive();
        if (tool.parent_tool_use_id) {
          insertChildToolUseBlock(stream, tool.parent_tool_use_id, tool);
        } else {
          stream.toolOutputAccumulated = '';
          stream.accumulatedText = '';
          stream.accumulatedReasoning = '';
          if (!stream.toolUsesArray.some(t => t.id === tool.id)) {
            stream.toolUsesArray = [...stream.toolUsesArray, tool];
          }
          insertToolUseBlock(stream, tool);
        }
        emit(stream, 'snapshot-updated');
      },
      onToolUsePending: (pending) => {
        markActive();
        insertPendingToolUseBlock(stream, pending);
        emit(stream, 'snapshot-updated');
      },
      onToolResult: (res) => {
        markActive();
        if (res.parent_tool_use_id) {
          insertChildToolResultBlock(stream, res.parent_tool_use_id, res);
        } else {
          stream.toolOutputAccumulated = '';
          const existingIdx = stream.toolResultsArray.findIndex(r => r.tool_use_id === res.tool_use_id);
          if (existingIdx >= 0) {
            const next = [...stream.toolResultsArray];
            next[existingIdx] = res;
            stream.toolResultsArray = next;
          } else {
            stream.toolResultsArray = [...stream.toolResultsArray, res];
          }
          insertToolResultBlock(stream, res);
        }
        emit(stream, 'snapshot-updated');
      },
      onToolOutput: (data) => {
        markActive();
        const next = stream.toolOutputAccumulated + (stream.toolOutputAccumulated ? '\n' : '') + data;
        stream.toolOutputAccumulated = next.length > 5000 ? next.slice(-5000) : next;
        emit(stream, 'snapshot-updated');
      },
      onCompact: (data) => {
        markActive();
        updateOrCreateCompactBlock(stream, data.phase, data.text, data.summary);
        const lastBlock = stream.streamingBlocksArray[stream.streamingBlocksArray.length - 1];
        if (lastBlock?.type === 'compact') {
          stream.snapshot = {
            ...stream.snapshot,
            statusText: lastBlock.isStreaming
              ? `Compressing context...`
              : (lastBlock.compactSummary ? `Context compressed` : undefined),
          };
        }
        emit(stream, 'snapshot-updated');
      },
      onToolProgress: (toolName, elapsed) => {
        markActive();
        stream.snapshot = { ...stream.snapshot, statusText: `Running ${toolName}... (${elapsed}s)` };
        emit(stream, 'snapshot-updated');
      },
      onStatus: (text) => {
        markActive();
        if (text?.startsWith('Connected (')) {
          stream.snapshot = { ...stream.snapshot, statusText: text };
          emit(stream, 'snapshot-updated');
          setTimeout(() => {
            // Only clear if still the same status
            if (stream.snapshot.statusText === text) {
              stream.snapshot = { ...stream.snapshot, statusText: undefined };
              emit(stream, 'snapshot-updated');
            }
          }, 2000);
        } else {
          stream.snapshot = { ...stream.snapshot, statusText: text };
          emit(stream, 'snapshot-updated');
        }
      },
      onWarning: (message) => {
        markActive();
        stream.streamingBlocksArray = [
          ...stream.streamingBlocksArray,
          {
            type: 'warning',
            id: `warning-${Date.now()}`,
            content: message,
          },
        ];
        emit(stream, 'snapshot-updated');
      },
      onPermissionRequest: (permData) => {
        markActive();
        stream.snapshot = {
          ...stream.snapshot,
          pendingPermission: permData,
          permissionResolved: null,
        };
        emit(stream, 'permission-request');
      },
      onUserQuestion: (questionData) => {
        markActive();
        stream.snapshot = {
          ...stream.snapshot,
          pendingQuestions: [...(stream.snapshot.pendingQuestions || []), {
            questionId: questionData.questionId,
            question: questionData.question,
            options: questionData.options,
            multiSelect: questionData.multiSelect,
          }],
        };
        window.dispatchEvent(new CustomEvent('user-question', { 
          detail: { sessionId: stream.sessionId, ...questionData }
        }));
        emit(stream, 'snapshot-updated');
      },
      onToolTimeout: (toolName, elapsedSeconds) => {
        console.log('[stream-session-manager] tool_timeout event:', toolName, elapsedSeconds);
        markActive();
        stream.toolTimeoutInfo = { toolName, elapsedSeconds };
      },
      onModeChanged: (sdkMode) => {
        markActive();
        if (params.onModeChanged) {
          params.onModeChanged(sdkMode);
        }
      },
      onTaskUpdate: () => {
        markActive();
        window.dispatchEvent(new CustomEvent('tasks-updated'));
      },
      onKeepAlive: () => {
        markActive();
      },
      onError: (acc) => {
        markActive();
        stream.accumulatedText = acc;
        updateOrAppendTextBlock(stream, 'text', acc);
        emit(stream, 'snapshot-updated');
      },
      onInitMeta: (meta) => {
        markActive();
        params.onInitMeta?.(meta);
      },
      onSkillsUpdated: (data) => {
        markActive();
        params.onSkillsUpdated?.(data);
      },
      onMemoryChanged: (data) => {
        markActive();
        showToast({ type: 'info', message: `${data.title} ${data.message}`, duration: 4000 });
      },
      onResult: (usage) => {
        markActive();
        stream.snapshot = { ...stream.snapshot, lastUsage: usage ?? null };
        emit(stream, 'snapshot-updated');
      },
      onStopped: () => {
        markActive();
        backendStopped = true;
      },
    });

    // Stream completed successfully — build final message content preserving temporal order
    const accumulated = result.accumulated;
    const accumulatedReasoning = stream.accumulatedReasoning;
    const finalToolUses = stream.toolUsesArray;
    const finalToolResults = stream.toolResultsArray;
    const finalBlocks = stream.streamingBlocksArray;
    const hasTools = finalToolUses.length > 0 || finalToolResults.length > 0;
    const hasReasoning = accumulatedReasoning.trim().length > 0;
    const hasBlocks = finalBlocks.length > 0;
    const hasAccumulatedError = accumulated.includes('**Error:**');

    let messageContent = accumulated.trim();
    if (hasBlocks || hasAccumulatedError) {
      const contentBlocks: Array<Record<string, unknown>> = [];
      for (const block of finalBlocks) {
        if (block.type === 'text') {
          contentBlocks.push({ type: 'text', text: block.content });
        } else if (block.type === 'reasoning') {
          contentBlocks.push({ type: 'reasoning', reasoning: block.content, duration: Math.ceil((block.durationMs ?? 0) / 1000) || undefined });
        } else if (block.type === 'tool_use') {
          const toolInfo = finalToolUses.find(t => t.id === block.toolId);
          contentBlocks.push({
            type: 'tool_use',
            id: block.toolId!,
            name: block.toolName!,
            input: toolInfo?.input ?? {},
          });
        } else if (block.type === 'tool_result') {
          contentBlocks.push({
            type: 'tool_result',
            tool_use_id: block.toolId!,
            content: block.content,
            ...(block.isError ? { is_error: true } : {}),
          });
        } else if (block.type === 'compact') {
          contentBlocks.push({
            type: 'compact',
            phase: block.compactPhase,
            summary: block.compactSummary,
            content: block.content,
            duration: Math.ceil((block.durationMs ?? 0) / 1000) || undefined,
          });
        } else if (block.type === 'warning') {
          contentBlocks.push({ type: 'warning', content: block.content });
        }
      }
      // Append accumulated error message if present (e.g. max_turns error)
      if (accumulated.trim()) {
        contentBlocks.push({ type: 'text', text: accumulated.trim() });
      }
      if (contentBlocks.length > 0) {
        messageContent = JSON.stringify(contentBlocks);
      }
    } else if ((hasTools && messageContent) || hasReasoning) {
      // Fallback for older streams without streamingBlocksArray
      const contentBlocks: Array<Record<string, unknown>> = [];
      if (accumulatedReasoning.trim()) {
        contentBlocks.push({ type: 'reasoning', reasoning: accumulatedReasoning.trim() });
      }
      if (accumulated.trim()) {
        contentBlocks.push({ type: 'text', text: accumulated.trim() });
      }
      for (const tu of finalToolUses) {
        contentBlocks.push({ type: 'tool_use', id: tu.id, name: tu.name, input: tu.input });
        const tr = finalToolResults.find(r => r.tool_use_id === tu.id);
        if (tr) {
          contentBlocks.push({ type: 'tool_result', tool_use_id: tr.tool_use_id, content: tr.content });
        }
      }
      messageContent = JSON.stringify(contentBlocks);
    }

    const completionPhase = backendStopped ? 'stopped' : 'completed';

    // Update snapshot with completion info
    markBlocksComplete(stream);
    stream.snapshot = {
      ...buildSnapshot(stream),
      phase: completionPhase,
      completedAt: Date.now(),
      errorCode: null,
      errorParams: null,
      finalMessageContent: messageContent || null,
      pendingQuestions: [],
      statusText: undefined,
      pendingPermission: null,
      permissionResolved: null,
    };
    stream.accumulatedText = '';
    stream.accumulatedReasoning = '';
    stream.toolUsesArray = [];
    stream.toolResultsArray = [];
    stream.toolOutputAccumulated = '';

    cleanupTimers(stream);
    emit(stream, 'completed');
    scheduleGC(stream);

    // Refresh file tree after completion
    window.dispatchEvent(new CustomEvent('refresh-file-tree'));

  } catch (error) {
    cleanupTimers(stream);

    if (error instanceof DOMException && error.name === 'AbortError') {
      if (stream.isIdleTimeout) {
        const idleSecs = Math.round(STREAM_IDLE_TIMEOUT_MS / 1000);

        stream.snapshot = {
          ...buildSnapshot(stream),
          phase: 'error',
          completedAt: Date.now(),
          error: `Stream idle timeout (${idleSecs}s)`,
          errorCode: 'streamError.idleTimeout',
          errorParams: { seconds: idleSecs },
          finalMessageContent: null,
          pendingQuestions: [],
          statusText: undefined,
          pendingPermission: null,
          permissionResolved: null,
        };
        stream.accumulatedText = '';
        stream.streamingBlocksArray = [];
        stream.toolUsesArray = [];
        stream.toolResultsArray = [];
        stream.toolOutputAccumulated = '';
        emit(stream, 'completed');
        // Clear stale SDK session so next message starts fresh
        fetch(`/api/chat/sessions/${encodeURIComponent(stream.sessionId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sdk_session_id: '' }),
        }).catch(() => { });
        scheduleGC(stream);
      } else if (stream.toolTimeoutInfo) {
        // Tool timeout — auto-retry
        const timeoutInfo = stream.toolTimeoutInfo;
        const partialContent = stream.accumulatedText.trim()
          ? stream.accumulatedText.trim() + `\n\n*(tool ${timeoutInfo.toolName} timed out after ${timeoutInfo.elapsedSeconds}s)*`
          : null;

        stream.snapshot = {
          ...buildSnapshot(stream),
          phase: 'stopped',
          completedAt: Date.now(),
          finalMessageContent: partialContent,
          pendingQuestions: [],
          statusText: undefined,
          pendingPermission: null,
          permissionResolved: null,
        };
        stream.accumulatedText = '';
        stream.streamingBlocksArray = [];
        stream.toolUsesArray = [];
        stream.toolResultsArray = [];
        stream.toolOutputAccumulated = '';
        stream.toolTimeoutInfo = null;
        emit(stream, 'completed');
        scheduleGC(stream);

        // Auto-retry via sendMessageFn
        if (stream.sendMessageFn) {
          const fn = stream.sendMessageFn;
          setTimeout(() => {
            fn(
              `The previous tool "${timeoutInfo.toolName}" timed out after ${timeoutInfo.elapsedSeconds} seconds. Please try a different approach to accomplish the task. Avoid repeating the same operation that got stuck.`
            );
          }, 500);
        }
      } else {
        // User manually stopped — preserve streaming content
        const partialBlocks: Array<Record<string, unknown>> = [];
        const finalBlocks = stream.streamingBlocksArray;
        const finalToolUses = stream.toolUsesArray;
        for (const block of finalBlocks) {
          if (block.type === 'text') {
            if (block.content.trim()) partialBlocks.push({ type: 'text', text: block.content.trim() });
          } else if (block.type === 'reasoning') {
            partialBlocks.push({ type: 'reasoning', reasoning: block.content, duration: Math.ceil((block.durationMs ?? 0) / 1000) || undefined });
          } else if (block.type === 'tool_use' && !block.isPending) {
            const toolInfo = finalToolUses.find(t => t.id === block.toolId);
            partialBlocks.push({ type: 'tool_use', id: block.toolId!, name: block.toolName!, input: toolInfo?.input ?? {} });
          } else if (block.type === 'tool_result') {
            partialBlocks.push({ type: 'tool_result', tool_use_id: block.toolId!, content: block.content, ...(block.isError ? { is_error: true } : {}) });
          }
        }
        if (stream.accumulatedText.trim()) {
          partialBlocks.push({ type: 'text', text: stream.accumulatedText.trim() });
        }
        const partialContent = partialBlocks.length > 0 ? JSON.stringify(partialBlocks) : (stream.accumulatedText.trim() || null);

        stream.snapshot = {
          ...buildSnapshot(stream),
          phase: 'stopped',
          completedAt: Date.now(),
          errorCode: null,
          errorParams: null,
          finalMessageContent: partialContent,
          pendingQuestions: [],
          statusText: undefined,
          pendingPermission: null,
          permissionResolved: null,
        };

        emit(stream, 'completed');
        scheduleGC(stream);
      }
    } else {
      // Non-abort error
      const errMsg = error instanceof Error ? error.message : 'Unknown error';
      const isSessionBusy = (error as { code?: string })?.code === 'SESSION_BUSY';
      stream.snapshot = {
        ...buildSnapshot(stream),
        phase: 'error',
        completedAt: Date.now(),
        error: errMsg,
        errorCode: isSessionBusy ? 'streamError.sessionBusy' : 'streamError.general',
        errorParams: isSessionBusy ? null : { message: errMsg },
        finalMessageContent: null,
        pendingQuestions: [],
        statusText: undefined,
        pendingPermission: null,
        permissionResolved: null,
      };
      stream.accumulatedText = '';
      stream.streamingBlocksArray = [];
      stream.toolUsesArray = [];
      stream.toolResultsArray = [];
      stream.toolOutputAccumulated = '';
      emit(stream, 'completed');
      scheduleGC(stream);
    }
  }
}

// ==========================================
// Stop
// ==========================================

export async function stopStream(sessionId: string): Promise<void> {
  const stream = getStreamsMap().get(sessionId);
  if (!stream || stream.snapshot.phase !== 'active') return;

  try {
    await fetch('/api/chat/interrupt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    });
  } catch {
  }

  setTimeout(() => {
    if (stream.snapshot.phase === 'active') {
      stream.abortController.abort();
    }
  }, 10_000);
}

// ==========================================
// Subscribe
// ==========================================

export function subscribe(sessionId: string, listener: StreamEventListener): () => void {
  const listenersMap = getListenersMap();
  let listeners = listenersMap.get(sessionId);
  if (!listeners) {
    listeners = new Set();
    listenersMap.set(sessionId, listeners);
  }
  listeners.add(listener);

  return () => {
    listeners!.delete(listener);
    if (listeners!.size === 0) {
      listenersMap.delete(sessionId);
    }
  };
}

// ==========================================
// Snapshot access
// ==========================================

export function getSnapshot(sessionId: string): SessionStreamSnapshot | null {
  const stream = getStreamsMap().get(sessionId);
  if (!stream) return null;
  // Don't return stale placeholder entries
  if (stream.snapshot.startedAt === 0) return null;
  return stream.snapshot;
}

export function isStreamActive(sessionId: string): boolean {
  const stream = getStreamsMap().get(sessionId);
  return stream?.snapshot.phase === 'active' || false;
}

export function getActiveSessionIds(): string[] {
  const ids: string[] = [];
  for (const [id, stream] of getStreamsMap()) {
    if (stream.snapshot.phase === 'active') {
      ids.push(id);
    }
  }
  return ids;
}

// ==========================================
// Permission response
// ==========================================

export async function respondToPermission(
  sessionId: string,
  decision: 'allow' | 'allow_session' | 'deny',
  updatedInput?: Record<string, unknown>,
  denyMessage?: string,
): Promise<void> {
  const stream = getStreamsMap().get(sessionId);
  if (!stream || !stream.snapshot.pendingPermission) return;

  const perm = stream.snapshot.pendingPermission;

  const body = {
    permissionRequestId: perm.permissionRequestId,
    decision: decision === 'deny'
      ? { behavior: 'deny' as const, message: denyMessage }
      : {
        behavior: 'allow' as const,
        ...(decision === 'allow_session' && perm.suggestions
          ? { updatedPermissions: perm.suggestions }
          : {}),
        ...(updatedInput ? { updatedInput } : {}),
      },
  };

  // Update snapshot immediately
  stream.snapshot = {
    ...stream.snapshot,
    permissionResolved: decision === 'deny' ? 'deny' : 'allow',
  };
  emit(stream, 'snapshot-updated');

  try {
    await fetch('/api/chat/permission', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    // Best effort - network errors are ignored
  }

  // Clear permission state after delay (only if no new request arrived)
  const answeredId = perm.permissionRequestId;
  setTimeout(() => {
    if (stream.snapshot.pendingPermission?.permissionRequestId === answeredId) {
      stream.snapshot = {
        ...stream.snapshot,
        pendingPermission: null,
        permissionResolved: null,
      };
      emit(stream, 'snapshot-updated');
    }
  }, 1000);
}

// ==========================================
// Cleanup
// ==========================================

export function clearSnapshot(sessionId: string): void {
  const stream = getStreamsMap().get(sessionId);
  if (stream && stream.snapshot.phase !== 'active') {
    if (stream.gcTimer) clearTimeout(stream.gcTimer);
    // Reset the snapshot (listeners are in a separate registry)
    stream.snapshot = {
      ...stream.snapshot,
      startedAt: 0,
      finalMessageContent: null,
      pendingQuestions: [],
    };
  }
}
