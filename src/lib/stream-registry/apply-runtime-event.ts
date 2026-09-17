import type { ServerStreamState } from './types';
import type {
  PermissionRequestEvent,
  AgentRuntimeEvent,
  TokenUsage,
  ToolUseInfo,
  ToolResultInfo,
} from '@/types';
import {
  getSdkResultErrorMessage,
  isSdkResultError,
} from '@/lib/error-classifier';
import { normalizeUserQuestionOptions } from '@/lib/user-question-options';
import {
  insertChildToolResultBlock,
  insertChildToolUseBlock,
  insertPendingToolUseBlock,
  insertToolResultBlock,
  insertToolUseBlock,
  markChildTaskDone,
  updateOrCreateCompactBlock,
  updateOrAppendChildTextBlock,
  updateOrAppendTextBlock,
} from '../stream-session-manager/stream-blocks';

/**
 * Per-state accumulators for subagent text/reasoning deltas.
 *
 * Runtime text/reasoning events carry deltas, and `updateOrAppendChildTextBlock`
 * expects the FULL accumulated content for a given (parent_tool_use_id,
 * task_index) sub-key. The renderer maintains these maps in
 * the renderer event reducer; the server needs its own copy. Keyed by state via
 * WeakMap so cleanup is automatic when the state is GC'd.
 */
interface SubAccumulators {
  /** key: `${parentToolUseId}::${taskIndex | 'x'}` → accumulated text */
  textBySubKey: Map<string, string>;
  /** key: `${parentToolUseId}::${taskIndex | 'x'}` → accumulated reasoning */
  reasoningBySubKey: Map<string, string>;
}

const subAccumulators = new WeakMap<ServerStreamState, SubAccumulators>();

function getSubAccumulators(state: ServerStreamState): SubAccumulators {
  let acc = subAccumulators.get(state);
  if (!acc) {
    acc = { textBySubKey: new Map(), reasoningBySubKey: new Map() };
    subAccumulators.set(state, acc);
  }
  return acc;
}

interface RawSdkUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

function toTokenUsage(raw: RawSdkUsage): TokenUsage {
  const totalInput = raw.total_input_tokens
    || ((raw.input_tokens || 0)
      + (raw.cache_read_input_tokens || 0)
      + (raw.cache_creation_input_tokens || 0));
  return {
    inputTokens: raw.input_tokens ?? 0,
    outputTokens: raw.output_tokens ?? 0,
    totalInputTokens: totalInput,
    cacheReadTokens: raw.cache_read_input_tokens ?? 0,
    cacheCreationTokens: raw.cache_creation_input_tokens ?? 0,
  };
}

const DIAGNOSTIC_CATEGORIES = new Set([
  'AUTH_REJECTED', 'AUTH_FORBIDDEN', 'AUTH_STYLE_MISMATCH',
  'NO_CREDENTIALS', 'PROVIDER_NOT_APPLIED', 'MODEL_NOT_AVAILABLE',
  'NETWORK_UNREACHABLE', 'ENDPOINT_NOT_FOUND', 'PROCESS_CRASH',
  'CLI_NOT_FOUND', 'UNSUPPORTED_FEATURE',
]);

function buildDiagnosticHint(category: string | undefined): string | undefined {
  if (!category) return undefined;
  return DIAGNOSTIC_CATEGORIES.has(category)
    ? '\n\n💡 [Run Provider Diagnostics](/settings#providers) to troubleshoot.'
    : undefined;
}

function buildErrorDisplay(data: string): string {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(data);
  } catch {
    return data;
  }
  if (!parsed.category || !parsed.userMessage) return data;

  let display = parsed.userMessage as string;
  if (parsed.actionHint) display += `\n\n**What to do:** ${parsed.actionHint}`;
  if (parsed.details) display += `\n\nDetails: ${parsed.details}`;
  const hint = buildDiagnosticHint(parsed.category as string);
  if (hint) display += hint;
  return display;
}

/**
 * Apply a typed Agent runtime event to `ServerStreamState`.
 *
 * Server-side counterpart of the renderer's event-handlers.ts callbacks,
 * stripped of browser deps (no showToast, no window events, no emit/RAF).
 * The caller is responsible for fan-out and snapshot delivery; this function
 * only mutates the state's snapshot-related fields.
 */
export function applyRuntimeEvent(state: ServerStreamState, event: AgentRuntimeEvent): void {
  state.lastEventTime = Date.now();
  const ptuid = event.parent_tool_use_id;
  const isSubagent = !!ptuid;
  const taskIndex = event.task_index;
  const taskDescription = event.task_description;
  const subKey = taskIndex === undefined
    ? (ptuid ?? '')
    : `${ptuid ?? ''}::${taskIndex}`;

  switch (event.type) {
    case 'text': {
      if (isSubagent && ptuid) {
        const acc = getSubAccumulators(state);
        const prev = acc.textBySubKey.get(subKey) || '';
        const next = prev + event.data;
        acc.textBySubKey.set(subKey, next);
        updateOrAppendChildTextBlock(state, ptuid, 'text', next, taskIndex, taskDescription);
      } else {
        state.accumulatedText = state.accumulatedText + event.data;
        updateOrAppendTextBlock(state, 'text', state.accumulatedText);
      }
      break;
    }

    case 'reasoning': {
      if (isSubagent && ptuid) {
        const acc = getSubAccumulators(state);
        const prev = acc.reasoningBySubKey.get(subKey) || '';
        const next = prev + event.data;
        acc.reasoningBySubKey.set(subKey, next);
        updateOrAppendChildTextBlock(state, ptuid, 'reasoning', next, taskIndex, taskDescription);
      } else {
        state.accumulatedReasoning = state.accumulatedReasoning + event.data;
        updateOrAppendTextBlock(state, 'reasoning', state.accumulatedReasoning);
      }
      break;
    }

    case 'tool_use': {
      try {
        const toolData = JSON.parse(event.data) as { id: string; name: string; input: unknown };
        const tool: ToolUseInfo & {
          parent_tool_use_id?: string;
          task_index?: number;
          task_description?: string;
        } = {
          id: toolData.id,
          name: toolData.name,
          input: toolData.input,
          parent_tool_use_id: ptuid,
          task_index: taskIndex,
          task_description: taskDescription,
        };
        if (ptuid) {
          const acc = getSubAccumulators(state);
          acc.textBySubKey.delete(subKey);
          acc.reasoningBySubKey.delete(subKey);
          insertChildToolUseBlock(state, ptuid, tool, taskIndex, taskDescription);
        } else {
          // Mirror renderer state: reset both text and reasoning
          // accumulators on top-level tool_use boundary
          state.toolOutputAccumulated = '';
          state.accumulatedText = '';
          state.accumulatedReasoning = '';
          if (!state.toolUsesArray.some((t) => t.id === tool.id)) {
            state.toolUsesArray = [...state.toolUsesArray, tool];
          }
          insertToolUseBlock(state, tool);
        }
      } catch {
        // malformed tool_use data — skip
      }
      break;
    }

    case 'tool_use_pending': {
      try {
        const pendingData = JSON.parse(event.data) as {
          tool_name: string;
          tool_use_id: string;
        };
        if (ptuid) {
          // No child pending inserter in stream-blocks; skip (renderer also
          // routes top-level only via insertPendingToolUseBlock)
          insertPendingToolUseBlock(state, {
            tool_name: pendingData.tool_name,
            tool_use_id: pendingData.tool_use_id,
            parent_tool_use_id: ptuid,
            task_index: taskIndex,
            task_description: taskDescription,
          });
        } else {
          insertPendingToolUseBlock(state, {
            tool_name: pendingData.tool_name,
            tool_use_id: pendingData.tool_use_id,
            parent_tool_use_id: ptuid,
            task_index: taskIndex,
            task_description: taskDescription,
          });
        }
      } catch {
        // malformed — skip
      }
      break;
    }

    case 'tool_result': {
      try {
        const resultData = JSON.parse(event.data) as {
          tool_use_id: string;
          content: string;
          is_error?: boolean;
          metadata?: unknown;
        };
        const result: ToolResultInfo & {
          parent_tool_use_id?: string;
          task_index?: number;
          task_description?: string;
        } = {
          tool_use_id: resultData.tool_use_id,
          content: resultData.content,
          is_error: resultData.is_error,
          parent_tool_use_id: ptuid,
          task_index: taskIndex,
          task_description: taskDescription,
          metadata: resultData.metadata,
        };
        if (ptuid) {
          insertChildToolResultBlock(state, ptuid, result, taskIndex);
        } else {
          state.toolOutputAccumulated = '';
          const existingIdx = state.toolResultsArray.findIndex(
            (r) => r.tool_use_id === result.tool_use_id,
          );
          if (existingIdx >= 0) {
            const next = [...state.toolResultsArray];
            next[existingIdx] = result;
            state.toolResultsArray = next;
          } else {
            state.toolResultsArray = [...state.toolResultsArray, result];
          }
          insertToolResultBlock(state, result);
        }
      } catch {
        // malformed tool_result data — skip
      }
      break;
    }

    case 'subagent_done': {
      try {
        const doneData = JSON.parse(event.data) as {
          parent_tool_use_id?: string;
          task_index?: number;
          task_description?: string;
          status?: 'completed' | 'failed' | 'aborted';
          subtype?: string;
          is_error?: boolean;
          max_turns_hit?: boolean;
        };
        const parent = doneData.parent_tool_use_id || ptuid;
        if (!parent) break;
        const status = doneData.status === 'aborted' || doneData.status === 'failed'
          ? doneData.status
          : (doneData.is_error ? 'failed' : 'completed');
        markChildTaskDone(
          state,
          parent,
          doneData.task_index ?? taskIndex,
          status,
          doneData.task_description ?? taskDescription,
        );
      } catch {
        // malformed — skip
      }
      break;
    }

    case 'tool_output': {
      // Progress events are JSON with _progress flag; otherwise raw stderr output.
      try {
        const parsed = JSON.parse(event.data) as { _progress?: boolean; tool_name?: string; elapsed_time_seconds?: number };
        if (parsed._progress) {
          // Server-side we don't care about progress status text; no-op.
          break;
        }
      } catch {
        // not JSON — fall through to raw output accumulation
      }
      const next = state.toolOutputAccumulated + (state.toolOutputAccumulated ? '\n' : '') + event.data;
      state.toolOutputAccumulated = next.length > 5000 ? next.slice(-5000) : next;
      break;
    }

    case 'compact': {
      try {
        const compactData = JSON.parse(event.data) as {
          phase: string;
          text?: string;
          summary?: string;
          error?: string;
        };
        updateOrCreateCompactBlock(state, compactData.phase, compactData.text, compactData.summary, compactData.error);
      } catch {
        // malformed compact data — skip
      }
      break;
    }

    case 'status': {
      // Status text is renderer-specific UI; we only care about cases that
      // affect the snapshot: session init statusText, warning blocks, and
      // retry banners.
      try {
        const statusData = JSON.parse(event.data) as {
          _internal?: boolean;
          session_id?: string;
          requested_model?: string;
          model?: string;
          type?: string;
          notification?: boolean;
          title?: string;
          message?: string;
          attempt?: number;
          error_type?: string;
          delay_ms?: number;
        };
        if (statusData._internal) break;
        if (statusData.session_id) {
          const tag = statusData.requested_model || statusData.model || 'agent';
          state.snapshot = { ...state.snapshot, statusText: `Connected (${tag})` };
        } else if (statusData.notification) {
          if (statusData.title === 'Warning' && statusData.message) {
            // Inline onWarning (renderer-only callback): append a warning block
            state.streamingBlocksArray = [
              ...state.streamingBlocksArray,
              { type: 'warning', id: `warning-${state.projectionClock?.id ?? Date.now()}`, content: statusData.message },
            ];
          } else if (statusData.title === 'Retrying' && typeof statusData.attempt === 'number') {
            // Inline handleRetry (ActiveStream-only; replicate on StreamCore)
            const retryId = `retry-${state.sessionId}`;
            state.streamingBlocksArray = [
              ...state.streamingBlocksArray.filter(
                (b) => b.id !== retryId && b.type !== 'text',
              ),
              { type: 'warning', id: retryId, content: '__retry__', retryAttempt: statusData.attempt },
            ];
            state.accumulatedText = '';
          }
          // Other notifications (skills_updated, memory-changed): renderer
          // concerns; no snapshot impact on server.
        } else {
          state.snapshot = { ...state.snapshot, statusText: event.data || undefined };
        }
      } catch {
        state.snapshot = { ...state.snapshot, statusText: event.data || undefined };
      }
      break;
    }

    case 'result': {
      try {
        const resultData = JSON.parse(event.data) as {
          is_error?: boolean;
          subtype?: string;
          errors?: string[];
          error_type?: string;
          num_turns?: number;
          usage?: RawSdkUsage;
        };
        if (isSdkResultError(resultData) && resultData.subtype) {
          const sdkError = resultData.errors?.join('\n') || '';
          const errorText = sdkError || getSdkResultErrorMessage(resultData.subtype, resultData.num_turns);
          const next = state.accumulatedText + '\n\n**Error:** ' + errorText;
          state.accumulatedText = next;
          // Inline updateOrAppendTextBlock for the error text
          updateOrAppendTextBlock(state, 'text', next);
          state.snapshot = {
            ...state.snapshot,
            statusText: undefined,
            error: errorText,
            errorCode: resultData.error_type === 'connection' ? 'streamError.connectionFailed' : 'streamError.general',
            errorParams: { message: errorText },
          };
        } else if (resultData.usage) {
          state.snapshot = { ...state.snapshot, lastUsage: toTokenUsage(resultData.usage) };
        }
      } catch {
        // malformed result — skip
      }
      break;
    }

    case 'usage': {
      try {
        const raw = JSON.parse(event.data) as RawSdkUsage;
        if (raw && typeof raw === 'object') {
          state.snapshot = { ...state.snapshot, lastUsage: toTokenUsage(raw) };
        }
      } catch {
        // malformed usage data — skip
      }
      break;
    }

    case 'permission_request': {
      try {
        const permData = event.data as unknown as PermissionRequestEvent;
        // Permission events can also be emitted as structured data by callers.
        // a JSON string. Parse defensively.
        const parsed = typeof permData === 'string'
          ? (JSON.parse(permData) as PermissionRequestEvent)
          : permData;
        state.snapshot = {
          ...state.snapshot,
          pendingPermission: parsed,
          permissionResolved: null,
        };
      } catch {
        // malformed permission_request — skip
      }
      break;
    }

    case 'permission_resolved': {
      try {
        const { permissionRequestId } = JSON.parse(event.data) as {
          permissionRequestId?: string;
        };
        if (state.snapshot.pendingPermission?.permissionRequestId === permissionRequestId) {
          state.snapshot = {
            ...state.snapshot,
            pendingPermission: null,
            permissionResolved: null,
          };
        }
      } catch {
        // malformed permission resolution — skip
      }
      break;
    }

    case 'user_question': {
      try {
        const questionData = JSON.parse(event.data) as {
          questionId: string;
          question: string;
          options?: unknown;
          allow_multiselect?: boolean;
          multiSelect?: boolean;
        };
        state.snapshot = {
          ...state.snapshot,
          pendingQuestions: [
            ...(state.snapshot.pendingQuestions || []),
            {
              questionId: questionData.questionId,
              question: questionData.question,
              options: normalizeUserQuestionOptions(questionData.options),
              multiSelect: questionData.allow_multiselect ?? questionData.multiSelect,
            },
          ],
        };
      } catch {
        // malformed user_question — skip
      }
      break;
    }

    case 'question_resolved': {
      try {
        const { questionId } = JSON.parse(event.data) as { questionId?: string };
        if (questionId) {
          state.snapshot = {
            ...state.snapshot,
            pendingQuestions: state.snapshot.pendingQuestions.filter(
              (question) => question.questionId !== questionId,
            ),
          };
        }
      } catch {
        // malformed question resolution — skip
      }
      break;
    }

    case 'tool_timeout': {
      try {
        const timeoutData = JSON.parse(event.data) as {
          tool_name: string;
          elapsed_seconds: number;
        };
        state.toolTimeoutInfo = {
          toolName: timeoutData.tool_name,
          elapsedSeconds: timeoutData.elapsed_seconds,
        };
      } catch {
        // malformed tool_timeout — skip
      }
      break;
    }

    case 'error': {
      const errorDisplay = buildErrorDisplay(event.data);
      const next = state.accumulatedText + '\n\n**Error:** ' + errorDisplay;
      state.accumulatedText = next;
      updateOrAppendTextBlock(state, 'text', next);
      state.snapshot = { ...state.snapshot, error: errorDisplay };
      break;
    }

    // Renderer-only events (no snapshot impact on server side):
    //   - mode_changed: SDK permission mode change (UI concern)
    //   - task_update: dispatches window event in renderer (no snapshot field)
    //   - keep_alive: only resets idle timer (handled by lastEventTime above)
    //   - stopped: triggers onStop callback (handled by stream completion)
    //   - assistant_uuid: SDK UUID for fork support (not tracked in snapshot)
    //   - done: stream complete (handled by consumeStream loop)
    //   - memory_changed: renderer shows toast (no snapshot field)
    //   - skills_updated: renderer passes through callback (no snapshot field)
    //   - init_meta: renderer passes through callback (no snapshot field)
    case 'mode_changed':
    case 'task_update':
    case 'keep_alive':
    case 'stopped':
    case 'assistant_uuid':
    case 'done':
      break;

    default:
      // Unknown event types — no-op (forward compatibility)
      break;
  }
}
