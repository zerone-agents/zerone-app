import { useRef, useCallback } from 'react';
import type { SSEEvent, PermissionRequestEvent, TokenUsage } from '@/types';
import { getSdkResultErrorMessage, isSdkResultError } from '@/lib/error-classifier';

interface ToolUseInfo {
  id: string;
  name: string;
  input: unknown;
  parent_tool_use_id?: string;
}

interface ToolResultInfo {
  tool_use_id: string;
  content: string;
  parent_tool_use_id?: string;
}

interface PendingToolUseInfo {
  tool_name: string;
  tool_use_id: string;
  parent_tool_use_id?: string;
}

export interface SSECallbacks {
  onText: (accumulated: string, parentToolUseId?: string) => void;
  onReasoning: (accumulated: string, parentToolUseId?: string) => void;
  onToolUse: (tool: ToolUseInfo) => void;
  onToolUsePending?: (tool: PendingToolUseInfo) => void;
  onToolResult: (result: ToolResultInfo) => void;
  onToolOutput: (data: string) => void;
  onToolProgress: (toolName: string, elapsedSeconds: number) => void;
  onCompact: (data: { phase: string; text?: string; summary?: string }) => void;
  onStatus: (text: string | undefined) => void;
  onWarning?: (message: string) => void;
  onPermissionRequest: (data: PermissionRequestEvent) => void;
  onUserQuestion?: (data: { questionId: string; question: string; options?: string[]; multiSelect?: boolean }) => void;
  onToolTimeout: (toolName: string, elapsedSeconds: number) => void;
  onModeChanged: (mode: string) => void;
  onTaskUpdate: (sessionId: string) => void;
  onKeepAlive: () => void;
  onError: (accumulated: string) => void;
  onInitMeta?: (meta: {
    tools?: unknown;
    slash_commands?: unknown;
    skills?: unknown;
    mcp_servers?: unknown;
    output_style?: string;
  }) => void;
  onSkillsUpdated?: (data: {
    skills?: string[];
    added?: string[];
    removed?: string[];
  }) => void;
  onMemoryChanged?: (data: {
    action: string;
    target: string;
    title: string;
    message: string;
  }) => void;
  onResult?: (usage?: TokenUsage) => void;
  onStopped?: () => void;
}

/**
 * Parse a single SSE line (after stripping "data: " prefix) and dispatch
 * to the appropriate callback.  Returns the updated accumulated text.
 */
function handleSSEEvent(
  event: SSEEvent,
  accumulated: string,
  accumulatedByParent: Map<string, string>,
  callbacks: SSECallbacks,
): string {
  const ptuid = event.parent_tool_use_id;
  const isSubagent = !!ptuid;

  switch (event.type) {
    case 'text': {
      if (isSubagent) {
        const prev = accumulatedByParent.get(ptuid!) || '';
        const next = prev + event.data;
        accumulatedByParent.set(ptuid!, next);
        callbacks.onText(next, ptuid);
      } else {
        const next = accumulated + event.data;
        callbacks.onText(next);
        return next;
      }
      return accumulated;
    }

    case 'tool_use': {
      try {
        const toolData = JSON.parse(event.data);
        callbacks.onToolUse({
          id: toolData.id,
          name: toolData.name,
          input: toolData.input,
          parent_tool_use_id: ptuid,
        });
      } catch {
        // skip malformed tool_use data
      }
      return accumulated;
    }

    case 'tool_use_pending': {
      try {
        const pendingData = JSON.parse(event.data);
        callbacks.onToolUsePending?.({
          tool_name: pendingData.tool_name,
          tool_use_id: pendingData.tool_use_id,
          parent_tool_use_id: ptuid,
        });
      } catch {
        // skip malformed tool_use_pending data
      }
      return accumulated;
    }

    case 'tool_result': {
      try {
        const resultData = JSON.parse(event.data);
        callbacks.onToolResult({
          tool_use_id: resultData.tool_use_id,
          content: resultData.content,
          parent_tool_use_id: ptuid,
        });
      } catch {
        // skip malformed tool_result data
      }
      return accumulated;
    }

    case 'tool_output': {
      try {
        const parsed = JSON.parse(event.data);
        if (parsed._progress) {
          callbacks.onToolProgress(parsed.tool_name, Math.round(parsed.elapsed_time_seconds));
          return accumulated;
        }
      } catch {
        // Not JSON - raw stderr output, fall through
      }
      callbacks.onToolOutput(event.data);
      return accumulated;
    }

    case 'compact': {
      try {
        const compactData = JSON.parse(event.data);
        callbacks.onCompact({
          phase: compactData.phase,
          text: compactData.text,
          summary: compactData.summary,
        });
      } catch {
        // skip malformed compact data
      }
      return accumulated;
    }

    case 'status': {
      try {
        const statusData = JSON.parse(event.data);
        // Skip internal-only status events (e.g. resume fallback notifications)
        if (statusData._internal) {
          return accumulated;
        }
        if (statusData.session_id) {
          callbacks.onStatus(`Connected (${statusData.requested_model || statusData.model || 'agent'})`);
          callbacks.onInitMeta?.({
            tools: statusData.tools,
            slash_commands: statusData.slash_commands,
            skills: statusData.skills,
            mcp_servers: statusData.mcp_servers,
            output_style: statusData.output_style,
          });
        } else if (statusData.type === 'skills_updated') {
          callbacks.onSkillsUpdated?.({
            skills: statusData.skills,
            added: statusData.added,
            removed: statusData.removed,
          });
        } else if (statusData.notification) {
          if (statusData.type === 'memory-changed') {
            callbacks.onMemoryChanged?.({
              action: statusData.action,
              target: statusData.target,
              title: statusData.title,
              message: statusData.message,
            });
          } else {
            if (statusData.title === 'Warning' && statusData.message) {
              callbacks.onWarning?.(statusData.message);
            }
            callbacks.onStatus(statusData.message || statusData.title || undefined);
          }
        } else {
          callbacks.onStatus(typeof event.data === 'string' ? event.data : undefined);
        }
      } catch {
        callbacks.onStatus(event.data || undefined);
      }
      return accumulated;
    }

    case 'result': {
      try {
        const resultData = JSON.parse(event.data);
        if (isSdkResultError(resultData) && resultData.subtype) {
          const sdkError = resultData.errors?.join('\n') || '';
          const errorText = sdkError || getSdkResultErrorMessage(resultData.subtype, resultData.num_turns);
          const next = accumulated + '\n\n**Error:** ' + errorText;
          callbacks.onError(next);
          callbacks.onStatus(undefined);
          return next;
        }
        let usage: TokenUsage | undefined;
        if (resultData.usage) {
          const raw = resultData.usage;
          const totalInput = raw.total_input_tokens
            || ((raw.input_tokens || 0)
              + (raw.cache_read_input_tokens || 0)
              + (raw.cache_creation_input_tokens || 0));
          usage = {
            inputTokens: raw.input_tokens ?? 0,
            outputTokens: raw.output_tokens ?? 0,
            totalInputTokens: totalInput,
            cacheReadTokens: raw.cache_read_input_tokens ?? 0,
            cacheCreationTokens: raw.cache_creation_input_tokens ?? 0,
          };
        }
        callbacks.onResult?.(usage);
      } catch {
        // skip
      }
      callbacks.onStatus(undefined);
      return accumulated;
    }

    case 'permission_request': {
      try {
        const permData: PermissionRequestEvent = JSON.parse(event.data);
        callbacks.onPermissionRequest(permData);
      } catch {
        // skip malformed permission_request data
      }
      return accumulated;
    }

    case 'user_question': {
      try {
        const questionData = JSON.parse(event.data);
        callbacks.onUserQuestion?.({
          questionId: questionData.questionId,
          question: questionData.question,
          options: questionData.options,
          multiSelect: questionData.allow_multiselect ?? questionData.multiSelect,
        });
      } catch {
        // skip malformed user_question data
      }
      return accumulated;
    }

    case 'tool_timeout': {
      try {
        const timeoutData = JSON.parse(event.data);
        callbacks.onToolTimeout(timeoutData.tool_name, timeoutData.elapsed_seconds);
      } catch {
        // skip malformed timeout data
      }
      return accumulated;
    }

    case 'mode_changed': {
      callbacks.onModeChanged(event.data);
      return accumulated;
    }

    case 'task_update': {
      try {
        const taskData = JSON.parse(event.data);
        callbacks.onTaskUpdate(taskData.session_id);
      } catch {
        // skip malformed task_update data
      }
      return accumulated;
    }

    case 'keep_alive': {
      callbacks.onKeepAlive();
      return accumulated;
    }

    case 'error': {
      // Try to parse structured error JSON from error-classifier
      let errorDisplay: string;
      try {
        const parsed = JSON.parse(event.data);
        if (parsed.category && parsed.userMessage) {
          // Structured error from classifier
          errorDisplay = parsed.userMessage;
          if (parsed.actionHint) {
            errorDisplay += `\n\n**What to do:** ${parsed.actionHint}`;
          }
          if (parsed.details) {
            errorDisplay += `\n\nDetails: ${parsed.details}`;
          }
          // Add diagnostic guidance for provider/auth related errors
          const diagCategories = new Set([
            'AUTH_REJECTED', 'AUTH_FORBIDDEN', 'AUTH_STYLE_MISMATCH',
            'NO_CREDENTIALS', 'PROVIDER_NOT_APPLIED', 'MODEL_NOT_AVAILABLE',
            'NETWORK_UNREACHABLE', 'ENDPOINT_NOT_FOUND', 'PROCESS_CRASH',
            'CLI_NOT_FOUND', 'UNSUPPORTED_FEATURE',
          ]);
          if (diagCategories.has(parsed.category)) {
            errorDisplay += '\n\n💡 [Run Provider Diagnostics](/settings#providers) to troubleshoot, or check the [Provider Setup Guide](https://www.yione.sh/docs/providers).';
          }
        } else {
          errorDisplay = event.data;
        }
      } catch {
        // Plain text error (backward compatible)
        errorDisplay = event.data;
      }
      const next = accumulated + '\n\n**Error:** ' + errorDisplay;
      callbacks.onError(next);
      return next;
    }

    case 'done': {
      return accumulated;
    }

    case 'stopped': {
      callbacks.onStopped?.();
      return accumulated;
    }

    default:
      return accumulated;
  }
}

/**
 * Reads an SSE response body and dispatches parsed events through callbacks.
 * Returns the final accumulated text and reasoning.
 */
export async function consumeSSEStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  callbacks: SSECallbacks,
): Promise<{ accumulated: string; reasoning: string }> {
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulated = '';
  let reasoning = '';
  let reasoningByParent: Map<string, string> | undefined;
  const accumulatedByParent = new Map<string, string>();

  let stopped = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;

      try {
        const event: SSEEvent = JSON.parse(line.slice(6));
        const ptuid = event.parent_tool_use_id;
        if (event.type === 'reasoning') {
          if (ptuid) {
            if (!reasoningByParent) reasoningByParent = new Map();
            const prev = reasoningByParent.get(ptuid) || '';
            const next = prev + event.data;
            reasoningByParent.set(ptuid, next);
            callbacks.onReasoning(next, ptuid);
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

/**
 * Hook that provides a stable consumeSSEStream function bound to the latest
 * callbacks via a ref, avoiding stale closures.
 */
export function useSSEStream() {
  const callbacksRef = useRef<SSECallbacks | null>(null);

  const processStream = useCallback(
    async (
      reader: ReadableStreamDefaultReader<Uint8Array>,
      callbacks: SSECallbacks,
    ) => {
      callbacksRef.current = callbacks;

      // Proxy through ref so callers always hit the latest callbacks
      const proxied: SSECallbacks = {
        onText: (a) => callbacksRef.current?.onText(a),
        onReasoning: (a) => callbacksRef.current?.onReasoning(a),
        onToolUse: (t) => callbacksRef.current?.onToolUse(t),
        onToolResult: (r) => callbacksRef.current?.onToolResult(r),
        onToolOutput: (d) => callbacksRef.current?.onToolOutput(d),
        onToolProgress: (n, s) => callbacksRef.current?.onToolProgress(n, s),
        onCompact: (d) => callbacksRef.current?.onCompact(d),
        onStatus: (t) => callbacksRef.current?.onStatus(t),
        onWarning: (m) => callbacksRef.current?.onWarning?.(m),
        onPermissionRequest: (d) => callbacksRef.current?.onPermissionRequest(d),
        onUserQuestion: (d) => callbacksRef.current?.onUserQuestion?.(d),
        onToolTimeout: (n, s) => callbacksRef.current?.onToolTimeout(n, s),
        onModeChanged: (m) => callbacksRef.current?.onModeChanged(m),
        onTaskUpdate: (s) => callbacksRef.current?.onTaskUpdate(s),
        onKeepAlive: () => callbacksRef.current?.onKeepAlive(),
        onError: (a) => callbacksRef.current?.onError(a),
        onInitMeta: (m) => callbacksRef.current?.onInitMeta?.(m),
        onSkillsUpdated: (d) => callbacksRef.current?.onSkillsUpdated?.(d),
        onMemoryChanged: (d) => callbacksRef.current?.onMemoryChanged?.(d),
        onResult: (u) => callbacksRef.current?.onResult?.(u),
        onStopped: () => callbacksRef.current?.onStopped?.(),
      };

      return consumeSSEStream(reader, proxied);
    },
    [],
  );

  return { processStream };
}
