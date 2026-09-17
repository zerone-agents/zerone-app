import { addMessage, updateMessageSdkId, updateSdkSessionId, updateSessionModel, syncSdkTasks, flushPendingTaskSyncs } from '@/lib/db';
import { wasSessionInterrupted } from '@/lib/conversation-registry';
import { getSdkResultErrorMessage, isSdkResultError } from '@/lib/error-classifier';
import { notifySessionComplete, notifySessionError } from '@/lib/telegram-bot';
import type { AgentRuntimeEvent, CompactStreamPayload, MessageContentBlock, TokenUsage } from '@/types';
import { isTerminalCompactPhase } from '@/types';
import { getDb, StreamGenerationStore } from '@/lib/db';
import type { StreamGenerationHandle } from '@/lib/stream-registry';
import { setPendingCollect, deletePendingCollect } from '@/lib/pending-collects';

interface CollectorState {
  contentBlocks: MessageContentBlock[];
  currentText: string;
  hasError: boolean;
  errorMessage: string;
  seenToolResultIds: Set<string>;
  reasoningStartTime: number | null;
  tokenUsage: TokenUsage | undefined;
  assistantSdkUuid: string | null;
}

function createState(): CollectorState {
  return {
    contentBlocks: [],
    currentText: '',
    hasError: false,
    errorMessage: '',
    seenToolResultIds: new Set(),
    reasoningStartTime: null,
    tokenUsage: undefined,
    assistantSdkUuid: null,
  };
}

function closeReasoningBlock(state: CollectorState): void {
  if (state.reasoningStartTime !== null) {
    const lastBlock = state.contentBlocks[state.contentBlocks.length - 1];
    if (lastBlock?.type === 'reasoning') {
      (lastBlock as { type: 'reasoning'; reasoning: string; duration?: number }).duration =
        Math.ceil((Date.now() - state.reasoningStartTime) / 1000);
    }
    state.reasoningStartTime = null;
  }
}

function flushText(state: CollectorState): void {
  if (state.currentText.trim()) {
    state.contentBlocks.push({ type: 'text', text: state.currentText });
    state.currentText = '';
  }
}

function handleTextEvent(state: CollectorState, event: AgentRuntimeEvent): void {
  closeReasoningBlock(state);
  state.currentText += event.data;
}

function handleReasoningEvent(state: CollectorState, event: AgentRuntimeEvent): void {
  flushText(state);
  const lastBlock = state.contentBlocks[state.contentBlocks.length - 1];
  if (lastBlock?.type === 'reasoning') {
    (lastBlock as { type: 'reasoning'; reasoning: string }).reasoning += event.data;
  } else {
    state.reasoningStartTime = Date.now();
    state.contentBlocks.push({ type: 'reasoning', reasoning: event.data });
  }
}

function handleToolUseEvent(state: CollectorState, event: AgentRuntimeEvent): void {
  closeReasoningBlock(state);
  flushText(state);
  try {
    const toolData = JSON.parse(event.data);
    state.contentBlocks.push({
      type: 'tool_use',
      id: toolData.id,
      name: toolData.name,
      input: toolData.input,
    });
  } catch {
    // skip malformed tool_use data
  }
}

function handleToolResultEvent(state: CollectorState, event: AgentRuntimeEvent): void {
  try {
    const resultData = JSON.parse(event.data);
    const newBlock = {
      type: 'tool_result' as const,
      tool_use_id: resultData.tool_use_id,
      content: resultData.content,
      is_error: resultData.is_error || false,
      ...(resultData.metadata !== undefined ? { metadata: resultData.metadata } : {}),
    };
    if (state.seenToolResultIds.has(resultData.tool_use_id)) {
      const idx = state.contentBlocks.findIndex(
        (b) => b.type === 'tool_result' && 'tool_use_id' in b && b.tool_use_id === resultData.tool_use_id
      );
      if (idx >= 0) {
        state.contentBlocks[idx] = newBlock;
      }
    } else {
      state.seenToolResultIds.add(resultData.tool_use_id);
      state.contentBlocks.push(newBlock);
    }
  } catch {
    // skip malformed tool_result data
  }
}

function handleCompactEvent(state: CollectorState, event: AgentRuntimeEvent): void {
  flushText(state);
  try {
    const compactData = JSON.parse(event.data) as CompactStreamPayload;
    const existingIdx = state.contentBlocks.findIndex(
      (b) => b.type === 'compact' && !isTerminalCompactPhase(b.phase)
    );
    if (existingIdx >= 0) {
      const block = state.contentBlocks[existingIdx];
      if (block.type === 'compact') {
        if (compactData.text) block.content = (block.content ?? '') + compactData.text;
        if (compactData.phase === 'end') {
          block.phase = 'end';
          block.summary = compactData.summary ?? '';
          if (compactData.compacted === false) block.compacted = false;
        }
        if (compactData.phase === 'failed') {
          block.phase = 'failed';
          block.error = compactData.error ?? '';
        }
      }
    } else {
      state.contentBlocks.push({
        type: 'compact',
        phase: compactData.phase,
        summary: compactData.summary,
        content: compactData.text,
        error: compactData.error,
        ...(compactData.compacted === false ? { compacted: false } : {}),
      });
    }
  } catch {
    // skip malformed compact data
  }
}

function handleStatusEvent(sessionId: string, state: CollectorState, event: AgentRuntimeEvent): void {
  try {
    const statusData = JSON.parse(event.data);
    if (statusData.session_id) {
      updateSdkSessionId(sessionId, statusData.session_id);
    }
    if (statusData.model) {
      updateSessionModel(sessionId, statusData.model);
    }
    if (statusData.notification && statusData.title === 'Warning' && statusData.message) {
      state.contentBlocks.push({ type: 'warning', content: statusData.message });
    }
  } catch {
    // skip malformed status data
  }
}

function handleTaskUpdateEvent(event: AgentRuntimeEvent): void {
  try {
    const taskData = JSON.parse(event.data);
    if (taskData.session_id && taskData.todos) {
      syncSdkTasks(taskData.session_id, taskData.todos);
    }
  } catch {
    // skip malformed task_update data
  }
}

function handleErrorEvent(state: CollectorState, event: AgentRuntimeEvent): void {
  state.hasError = true;
  state.errorMessage = event.data || 'Unknown error';
}

function handleResultEvent(sessionId: string, state: CollectorState, event: AgentRuntimeEvent): void {
  try {
    const resultData = JSON.parse(event.data);
    if (isSdkResultError(resultData) && resultData.subtype) {
      state.hasError = true;
      const rawError = resultData.errors?.join('\n') || getSdkResultErrorMessage(resultData.subtype, resultData.num_turns);
      state.errorMessage = rawError;
      flushText(state);
    }
    if (resultData.session_id) {
      updateSdkSessionId(sessionId, resultData.session_id);
    }
    if (resultData.usage) {
      state.tokenUsage = {
        inputTokens: resultData.usage.input_tokens ?? 0,
        outputTokens: resultData.usage.output_tokens ?? 0,
        totalInputTokens: resultData.usage.total_input_tokens ?? 0,
        cacheReadTokens: resultData.usage.cache_read_input_tokens ?? 0,
        cacheCreationTokens: resultData.usage.cache_creation_input_tokens ?? 0,
      };
    }
  } catch {
    // skip malformed result data
  }
}

function processRuntimeEvent(sessionId: string, state: CollectorState, event: AgentRuntimeEvent): boolean {
    // Skip subagent-internal events — these belong to Task tool children and
    // should not be flattened into the parent assistant message.
    if ((event as { parent_tool_use_id?: string }).parent_tool_use_id) {
      return false;
    }

    switch (event.type) {
      case 'permission_request':
      case 'tool_output':
      case 'tool_use_pending':
        break;
      case 'text':
        handleTextEvent(state, event);
        break;
      case 'reasoning':
        handleReasoningEvent(state, event);
        break;
      case 'tool_use':
        handleToolUseEvent(state, event);
        break;
      case 'tool_result':
        handleToolResultEvent(state, event);
        break;
      case 'compact':
        handleCompactEvent(state, event);
        break;
      case 'status':
        handleStatusEvent(sessionId, state, event);
        break;
      case 'task_update':
        handleTaskUpdateEvent(event);
        break;
      case 'error':
        handleErrorEvent(state, event);
        break;
      case 'result':
        handleResultEvent(sessionId, state, event);
        break;
      case 'assistant_uuid':
        state.assistantSdkUuid = event.data || null;
        break;
      case 'stopped':
      case 'done':
        return true;
    }
  return false;
}

function persistCollectedContent(sessionId: string, state: CollectorState): string[] {
  if (state.contentBlocks.length === 0) return [];

  const hasStructuredBlocks = state.contentBlocks.some(
    (b) => b.type === 'tool_use' || b.type === 'tool_result' || b.type === 'reasoning' || b.type === 'compact' || b.type === 'warning'
  );

  const content = hasStructuredBlocks
    ? JSON.stringify(state.contentBlocks)
    : state.contentBlocks
      .filter((b): b is Extract<MessageContentBlock, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();

  if (content) {
    const msg = addMessage(sessionId, 'assistant', content, state.tokenUsage);
    if (state.assistantSdkUuid) {
      try {
        updateMessageSdkId(msg.id, state.assistantSdkUuid);
      } catch {
        // best effort — fork still works without it (DB-only fallback)
      }
    }
    return [msg.id];
  }
  return [];
}

function persistOnError(sessionId: string, state: CollectorState): void {
  if (state.currentText.trim()) {
    state.contentBlocks.push({ type: 'text', text: state.currentText });
  }
  if (state.contentBlocks.length === 0) return;

  const hasToolBlocks = state.contentBlocks.some(
    (b) => b.type === 'tool_use' || b.type === 'tool_result'
  );
  const content = hasToolBlocks
    ? JSON.stringify(state.contentBlocks)
    : state.contentBlocks
      .filter((b): b is Extract<MessageContentBlock, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
  if (content) {
    try {
      addMessage(sessionId, 'assistant', content, state.tokenUsage);
    } catch {
      // Session deleted during streaming — nothing to save
    }
  }
}

function readWithTimeout(reader: ReadableStreamDefaultReader<AgentRuntimeEvent>, ms: number) {
  return new Promise<ReadableStreamReadResult<AgentRuntimeEvent>>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new DOMException('Reader timeout', 'AbortError'));
    }, ms);
    reader.read().then(
      (result) => { clearTimeout(timer); resolve(result); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

/** Retain the completed payload until saved. Timers do not keep the process alive.
 * This is process-local recovery, not a crash-durable journal.
 */
async function persistGenerationWithRetry(sessionId: string, state: CollectorState, generationId: string, terminalSeq: number) {
  const db = getDb();
  const store = new StreamGenerationStore(db);
  const proof = { sessionId, generationId, committedThroughSeq: terminalSeq, commitToken: crypto.randomUUID() };
  let delay = 1000;
  while (true) {
    // A closed/replaced database ends this database lifecycle. Never write a
    // retained answer into a different database, or resurrect a deleted session.
    if (!db.open) return;
    try {
      if (getDb() !== db) return;
      if (!db.prepare('SELECT 1 FROM chat_sessions WHERE id = ?').get(sessionId)) return;
      store.commitGenerationMessages(proof, () => {
        const messageIds = persistCollectedContent(sessionId, state);
        if (state.hasError) messageIds.push(addMessage(sessionId, 'error', state.errorMessage).id);
        return messageIds;
      });
      return;
    } catch (error) {
      console.error('[collectStreamResponse] Persistence failed; retry scheduled:', error);
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, delay);
        timer.unref?.();
      });
      delay = Math.min(delay * 2, 30000);
    }
  }
}

export function collectStreamResponse(
  stream: ReadableStream<AgentRuntimeEvent>,
  sessionId: string,
  telegramOpts: { sessionId?: string; sessionTitle?: string; workingDirectory?: string },
  onComplete?: () => void,
  generation?: StreamGenerationHandle,
): Promise<void> {
  const pending = collectResponse(stream, sessionId, telegramOpts, onComplete, generation);
  setPendingCollect(sessionId, pending);
  // Register every caller, including compaction, until persistence AND its
  // completion callback settle. Never remove another generation's pending work.
  const cleanup = () => deletePendingCollect(sessionId, pending);
  void pending.then(cleanup, cleanup);
  return pending;
}

async function collectResponse(
  stream: ReadableStream<AgentRuntimeEvent>,
  sessionId: string,
  telegramOpts: { sessionId?: string; sessionTitle?: string; workingDirectory?: string },
  onComplete?: () => void,
  generation?: StreamGenerationHandle,
) {
  const reader = stream.getReader();
  const state = createState();

  try {
    let streamDone = false;
    while (!streamDone) {
      const interrupted = wasSessionInterrupted(sessionId);
      let done: boolean;
      let value: AgentRuntimeEvent | undefined;
      if (interrupted) {
        try {
          const result = await readWithTimeout(reader, 10_000);
          done = result.done;
          value = result.value;
        } catch (readErr) {
          if (readErr instanceof DOMException && readErr.name === 'AbortError') {
            break;
          }
          throw readErr;
        }
      } else {
        const result = await reader.read();
        done = result.done;
        value = result.value;
      }
      if (done) break;

      if (processRuntimeEvent(sessionId, state, value!)) {
        streamDone = true;
      }
    }

    reader.cancel().catch(() => {});

    closeReasoningBlock(state);
    flushText(state);
    flushPendingTaskSyncs();
  } catch (e) {
    state.hasError = true;
    state.errorMessage = e instanceof Error ? e.message : 'Stream reading error';
  } finally {
    try {
      closeReasoningBlock(state);
      flushText(state);
      if (generation) {
        const terminalSeq = await generation.terminalObserved;
        // onComplete releases the session lock: keep ownership across retries
        // so a later query cannot append its messages ahead of this answer.
        await persistGenerationWithRetry(sessionId, state, generation.generationId, terminalSeq);
      } else if (state.hasError) {
        persistOnError(sessionId, state);
      } else {
        persistCollectedContent(sessionId, state);
      }
    } catch (error) {
      state.hasError = true;
      state.errorMessage = error instanceof Error ? error.message : String(error);
      console.error('[collectStreamResponse] Persistence failed:', state.errorMessage);
    }
    if (state.hasError) {
      notifySessionError(state.errorMessage, telegramOpts).catch(() => {});
    } else {
      const textSummary = state.contentBlocks
        .filter((b): b is Extract<MessageContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('')
        .trim();
      notifySessionComplete(textSummary || undefined, telegramOpts).catch(() => {});
    }
    onComplete?.();
  }
}
