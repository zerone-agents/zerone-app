import { useRef, useCallback } from 'react';
import { handleSSEEvent } from './useSSEStream/event-handlers';
export type { SSECallbacks } from './useSSEStream/event-handlers';

const SSE_READ_TIMEOUT_MS = 15_000;

function readWithTimeout<T>(
  reader: ReadableStreamDefaultReader<T>,
  ms: number,
): Promise<ReadableStreamReadResult<T>> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reader.cancel().catch(() => {});
      reject(new DOMException('SSE read timeout', 'TimeoutError'));
    }, ms);
    reader.read().then(
      (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export async function consumeSSEStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  callbacks: import('./useSSEStream/event-handlers').SSECallbacks,
): Promise<{ accumulated: string; reasoning: string }> {
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulated = '';
  let reasoning = '';
  let reasoningByParent: Map<string, string> | undefined;
  const accumulatedByParent = new Map<string, string>();

  let stopped = false;

  while (true) {
    const { done, value } = await readWithTimeout(reader, SSE_READ_TIMEOUT_MS);
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;

      try {
        const event: import('@/types').SSEEvent = JSON.parse(line.slice(6));
        if (event.type === 'snapshot') {
          const payload = (event as { snapshot?: import('@/types').SessionStreamSnapshot }).snapshot;
          if (payload) callbacks.onSnapshot?.(payload);
          continue;
        }
        const ptuid = event.parent_tool_use_id;
        if (event.type === 'reasoning') {
          if (ptuid) {
            if (!reasoningByParent) reasoningByParent = new Map();
            const taskIdx = event.task_index;
            const subKey = taskIdx === undefined ? ptuid : `${ptuid}::${taskIdx}`;
            const prev = reasoningByParent.get(subKey) || '';
            const next = prev + event.data;
            reasoningByParent.set(subKey, next);
            callbacks.onReasoning(next, ptuid, taskIdx, event.task_description);
          } else {
            reasoning += event.data;
            callbacks.onReasoning(reasoning);
          }
        } else {
          accumulated = handleSSEEvent(event, accumulated, accumulatedByParent, callbacks);
          if (event.type === 'tool_use' && !ptuid) {
            accumulated = '';
            reasoning = '';
          }
          if (event.type === 'stopped') {
            stopped = true;
          }
        }
      } catch {
        // skip malformed SSE lines
      }
    }

    if (stopped) {
      reader.cancel().catch(() => {});
      break;
    }
  }

  return { accumulated, reasoning };
}

export function useSSEStream() {
  const callbacksRef = useRef<import('./useSSEStream/event-handlers').SSECallbacks | null>(null);

  const processStream = useCallback(
    async (
      reader: ReadableStreamDefaultReader<Uint8Array>,
      callbacks: import('./useSSEStream/event-handlers').SSECallbacks,
    ) => {
      callbacksRef.current = callbacks;

      const proxied: import('./useSSEStream/event-handlers').SSECallbacks = {
        onText: (a, parentToolUseId) => callbacksRef.current?.onText(a, parentToolUseId),
        onReasoning: (a, parentToolUseId) => callbacksRef.current?.onReasoning(a, parentToolUseId),
        onToolUse: (t) => callbacksRef.current?.onToolUse(t),
        onToolResult: (r) => callbacksRef.current?.onToolResult(r),
        onSubagentDone: (info) => callbacksRef.current?.onSubagentDone?.(info),
        onToolOutput: (d) => callbacksRef.current?.onToolOutput(d),
        onToolProgress: (n, s) => callbacksRef.current?.onToolProgress(n, s),
        onCompact: (d) => callbacksRef.current?.onCompact(d),
        onStatus: (t) => callbacksRef.current?.onStatus(t),
        onWarning: (m) => callbacksRef.current?.onWarning?.(m),
        onRetry: (retry) => callbacksRef.current?.onRetry?.(retry),
        onPermissionRequest: (d) => callbacksRef.current?.onPermissionRequest(d),
        onUserQuestion: (d) => callbacksRef.current?.onUserQuestion?.(d),
        onToolTimeout: (n, s) => callbacksRef.current?.onToolTimeout(n, s),
        onModeChanged: (m) => callbacksRef.current?.onModeChanged(m),
        onTaskUpdate: (s, t) => callbacksRef.current?.onTaskUpdate(s, t),
        onKeepAlive: () => callbacksRef.current?.onKeepAlive(),
        onError: (a) => callbacksRef.current?.onError(a),
        onInitMeta: (m) => callbacksRef.current?.onInitMeta?.(m),
        onSkillsUpdated: (d) => callbacksRef.current?.onSkillsUpdated?.(d),
        onMemoryChanged: (d) => callbacksRef.current?.onMemoryChanged?.(d),
        onResult: (u) => callbacksRef.current?.onResult?.(u),
        onStopped: () => callbacksRef.current?.onStopped?.(),
        onSnapshot: (s) => callbacksRef.current?.onSnapshot?.(s),
      };

      return consumeSSEStream(reader, proxied);
    },
    [],
  );

  return { processStream };
}
