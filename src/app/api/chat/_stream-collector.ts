import { updateSessionModel } from '@/lib/db';
import { wasSessionInterrupted } from '@/lib/conversation-registry';
import { getSdkResultErrorContent, isSdkResultError } from '@/lib/error-classifier';
import { formatChatError } from '@/lib/chat-error-display';
import { notifySessionComplete, notifySessionError } from '@/lib/telegram-bot';
import type { AgentRuntimeEvent, CompactStreamPayload, MessageContentBlock, TokenUsage } from '@/types';
import { isTerminalCompactPhase } from '@/types';
import { getDb, StreamGenerationStore } from '@/lib/db';
import { settleStreamGeneration } from '@/lib/session-store/stream-settlement';
import { recordCompactFailure } from '@/lib/session-store/events';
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
  compactFailures: { error: string; createdAt: string }[];
  sawAssistantComplete: boolean;
  sawSuccessfulResult: boolean;
  sawTerminalEvent: boolean;
  requestedOutcome?: 'interrupted';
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
    compactFailures: [],
    sawAssistantComplete: false,
    sawSuccessfulResult: false,
    sawTerminalEvent: false,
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
  if (state.sawAssistantComplete) state.sawAssistantComplete = false;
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
  state.sawAssistantComplete = false;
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
  state.sawAssistantComplete = false;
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
    if (compactData.phase === 'failed') {
      // Keep occurrence time separate from terminal persistence/retry time.
      state.compactFailures.push({ error: compactData.error ?? '', createdAt: new Date().toISOString() });
    }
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
    if (statusData._internal && statusData.type === 'assistant_complete') {
      state.sawAssistantComplete = true;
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

function handleErrorEvent(state: CollectorState, event: AgentRuntimeEvent): void {
  state.hasError = true;
  state.errorMessage = event.data || 'Unknown error';
}

function handleResultEvent(sessionId: string, state: CollectorState, event: AgentRuntimeEvent): void {
  try {
    const resultData = JSON.parse(event.data);
    if (isSdkResultError(resultData)) {
      state.hasError = true;
      state.errorMessage = getSdkResultErrorContent(resultData);
      flushText(state);
    } else if (resultData.subtype === 'success') {
      state.sawSuccessfulResult = true;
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
        // SDK TodoWrite owns persistence; this stream is only a preview.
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
        state.sawTerminalEvent = true;
        return true;
      case 'done':
        state.sawTerminalEvent = true;
        return true;
    }
  return false;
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

/** Retry SQLite availability failures without copying the preview into history. */
async function persistGenerationWithRetry(sessionId: string, state: CollectorState, generationId: string, terminalSeq: number) {
  const db = getDb();
  let delay = 1000;
  let activeProducerDelay = 200;
  let activeProducerRetries = 0;
  while (true) {
    // A closed/replaced database ends this database lifecycle. Never write a
    // retained answer into a different database, or resurrect a deleted session.
    if (!db.open) return;
    try {
      if (getDb() !== db) return;
      if (!db.prepare('SELECT 1 FROM chat_sessions WHERE id = ?').get(sessionId)) return;
      for (const [attempt, failure] of state.compactFailures.entries()) {
        recordCompactFailure(db,sessionId,generationId,failure.error,{attempt,createdAt:failure.createdAt});
      }
      const requestedOutcome = state.hasError ? undefined : state.requestedOutcome;
      await settleStreamGeneration(sessionId,{generationId,terminalObserved:Promise.resolve(terminalSeq)},state.hasError?state.errorMessage:undefined,requestedOutcome);
      return;
    } catch (error) {
      // A started continuation can reach terminal while its SDK runtime is
      // still draining/closing. Wait for the late seal instead of forging
      // interrupted_at; the producer ends and a later handoff can commit it.
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('generation has active producer') && activeProducerRetries < 150) {
        const row = db.prepare('SELECT origin_kind FROM stream_generations WHERE session_id=? AND generation_id=?')
          .get(sessionId, generationId) as { origin_kind?: string | null } | undefined;
        if (row?.origin_kind === 'continuation') {
          activeProducerRetries++;
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, activeProducerDelay);
            timer.unref?.();
          });
          activeProducerDelay = Math.min(activeProducerDelay * 2, 1000);
          continue;
        }
      }
      // Invalid/missing SDK proof requires recovery, not an endless local retry.
      if (!(error instanceof Error) || !('code' in error) ||
          !/^SQLITE_(BUSY|LOCKED|IOERR|FULL)/.test(String(error.code))) {
        new StreamGenerationStore(db).interruptUncommittedInput(sessionId, generationId);
        throw error;
      }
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
  setPendingCollect(sessionId, pending, generation?.generationId);
  // Register every caller, including compaction, until persistence AND its
  // completion callback settle. Never remove another generation's pending work.
  const cleanup = () => deletePendingCollect(sessionId, pending, generation?.generationId);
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
  } catch (e) {
    state.hasError = true;
    state.errorMessage = e instanceof Error ? e.message : 'Stream reading error';
  } finally {
    try {
      closeReasoningBlock(state);
      flushText(state);
      if (generation) {
        // An explicit abort/drain can legally end the SDK stream without an
        // error result, but missing finish_reason/[DONE]/result-success means
        // the partial text is NOT a completed answer.
        if (state.sawTerminalEvent && !state.hasError && !state.sawSuccessfulResult && !state.sawAssistantComplete) {
          state.requestedOutcome = 'interrupted';
        }
        const terminalSeq = await generation.terminalObserved;
        // onComplete releases the session lock: keep ownership across retries
        // so a later query cannot append its messages ahead of this answer.
        await persistGenerationWithRetry(sessionId, state, generation.generationId, terminalSeq);
      } else {
        throw new Error('SDK generation identity required for stream settlement');
      }
    } catch (error) {
      state.hasError = true;
      state.errorMessage = error instanceof Error ? error.message : String(error);
      console.error('[collectStreamResponse] Persistence failed:', state.errorMessage);
    }
    const failedCompact=state.contentBlocks.find(block=>block.type==='compact'&&block.phase==='failed');
    if (state.hasError || failedCompact) {
      notifySessionError(formatChatError(state.errorMessage || (failedCompact?.type==='compact'?failedCompact.error??'':'')), telegramOpts).catch(() => {});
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
