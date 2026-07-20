import { addMessage, updateMessageSdkId, updateSdkSessionId, updateSessionModel, syncSdkTasks, flushPendingTaskSyncs } from '@/lib/db';
import { wasSessionInterrupted } from '@/lib/conversation-registry';
import { getSdkResultErrorMessage, isSdkResultError } from '@/lib/error-classifier';
import { notifySessionComplete, notifySessionError } from '@/lib/telegram-bot';
import type { SSEEvent, MessageContentBlock, TokenUsage } from '@/types';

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

function handleTextEvent(state: CollectorState, event: SSEEvent): void {
  closeReasoningBlock(state);
  state.currentText += event.data;
}

function handleReasoningEvent(state: CollectorState, event: SSEEvent): void {
  flushText(state);
  const lastBlock = state.contentBlocks[state.contentBlocks.length - 1];
  if (lastBlock?.type === 'reasoning') {
    (lastBlock as { type: 'reasoning'; reasoning: string }).reasoning += event.data;
  } else {
    state.reasoningStartTime = Date.now();
    state.contentBlocks.push({ type: 'reasoning', reasoning: event.data });
  }
}

function handleToolUseEvent(state: CollectorState, event: SSEEvent): void {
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

function handleToolResultEvent(state: CollectorState, event: SSEEvent): void {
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

function handleCompactEvent(state: CollectorState, event: SSEEvent): void {
  flushText(state);
  try {
    const compactData = JSON.parse(event.data);
    const existingIdx = state.contentBlocks.findIndex(
      (b) => b.type === 'compact' && b.phase !== 'end'
    );
    if (existingIdx >= 0) {
      const block = state.contentBlocks[existingIdx];
      if (block.type === 'compact') {
        if (compactData.text) block.content = (block.content ?? '') + compactData.text;
        if (compactData.phase === 'end') {
          block.phase = 'end';
          block.summary = compactData.summary ?? '';
        }
      }
    } else {
      state.contentBlocks.push({
        type: 'compact',
        phase: compactData.phase,
        summary: compactData.summary,
        content: compactData.text,
      });
    }
  } catch {
    // skip malformed compact data
  }
}

function handleStatusEvent(sessionId: string, state: CollectorState, event: SSEEvent): void {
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

function handleTaskUpdateEvent(event: SSEEvent): void {
  try {
    const taskData = JSON.parse(event.data);
    if (taskData.session_id && taskData.todos) {
      syncSdkTasks(taskData.session_id, taskData.todos);
    }
  } catch {
    // skip malformed task_update data
  }
}

function handleErrorEvent(state: CollectorState, event: SSEEvent): void {
  state.hasError = true;
  state.errorMessage = event.data || 'Unknown error';
}

function handleResultEvent(sessionId: string, state: CollectorState, event: SSEEvent): void {
  try {
    const resultData = JSON.parse(event.data);
    if (isSdkResultError(resultData) && resultData.subtype) {
      state.hasError = true;
      state.errorMessage = resultData.errors?.join('\n') || getSdkResultErrorMessage(resultData.subtype, resultData.num_turns);
      flushText(state);
      state.contentBlocks.push({ type: 'text', text: `**Error:** ${state.errorMessage}` });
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

function processSSELine(sessionId: string, state: CollectorState, line: string): boolean {
  if (!line.startsWith('data: ')) return false;

  try {
    const event: SSEEvent = JSON.parse(line.slice(6));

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
  } catch {
    // skip malformed lines
  }
  return false;
}

function persistCollectedContent(sessionId: string, state: CollectorState): void {
  if (state.contentBlocks.length === 0) return;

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
    try {
      const msg = addMessage(sessionId, 'assistant', content, state.tokenUsage);
      if (state.assistantSdkUuid) {
        try {
          updateMessageSdkId(msg.id, state.assistantSdkUuid);
        } catch {
          // best effort — fork still works without it (DB-only fallback)
        }
      }
    } catch (dbError) {
      console.warn('[collectStreamResponse] Failed to save assistant message (session may have been deleted):', dbError instanceof Error ? dbError.message : dbError);
    }
  }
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

function readWithTimeout(reader: ReadableStreamDefaultReader<string>, ms: number) {
  return new Promise<ReadableStreamReadResult<string>>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new DOMException('Reader timeout', 'AbortError'));
    }, ms);
    reader.read().then(
      (result) => { clearTimeout(timer); resolve(result); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

export async function collectStreamResponse(
  stream: ReadableStream<string>,
  sessionId: string,
  telegramOpts: { sessionId?: string; sessionTitle?: string; workingDirectory?: string },
  onComplete?: () => void,
) {
  console.log('[collectStreamResponse] sessionId:', sessionId);
  const reader = stream.getReader();
  const state = createState();

  try {
    let streamDone = false;
    while (!streamDone) {
      const interrupted = wasSessionInterrupted(sessionId);
      let done: boolean;
      let value: string | undefined;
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

      const lines = value!.split('\n');
      for (const line of lines) {
        if (processSSELine(sessionId, state, line)) {
          streamDone = true;
          break;
        }
      }
    }

    reader.cancel().catch(() => {});

    closeReasoningBlock(state);
    flushText(state);
    flushPendingTaskSyncs();
    persistCollectedContent(sessionId, state);
  } catch (e) {
    state.hasError = true;
    state.errorMessage = e instanceof Error ? e.message : 'Stream reading error';
    persistOnError(sessionId, state);
  } finally {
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
