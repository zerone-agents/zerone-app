import type { SSEEvent, PermissionRequestEvent, SessionStreamSnapshot, TokenUsage } from '@/types';
import { getSdkResultErrorMessage, isSdkResultError } from '@/lib/error-classifier';

interface RawSdkUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export function toTokenUsage(raw: RawSdkUsage): TokenUsage {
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

export interface ToolUseInfo {
  id: string;
  name: string;
  input: unknown;
  parent_tool_use_id?: string;
  task_index?: number;
  task_description?: string;
}

export interface ToolResultInfo {
  tool_use_id: string;
  content: string;
  parent_tool_use_id?: string;
  task_index?: number;
  task_description?: string;
  metadata?: unknown;
}

export interface PendingToolUseInfo {
  tool_name: string;
  tool_use_id: string;
  parent_tool_use_id?: string;
  task_index?: number;
  task_description?: string;
}

export interface SubagentDoneInfo {
  parent_tool_use_id: string;
  task_index?: number;
  task_description?: string;
  status: 'completed' | 'failed' | 'aborted';
  output?: string | null;
  error?: string | null;
  tools_used?: string[];
  subtype: string;
  is_error: boolean;
  max_turns_hit: boolean;
}

export interface SSECallbacks {
  onText: (accumulated: string, parentToolUseId?: string, taskIndex?: number, taskDescription?: string) => void;
  onReasoning: (accumulated: string, parentToolUseId?: string, taskIndex?: number, taskDescription?: string) => void;
  onToolUse: (tool: ToolUseInfo) => void;
  onToolUsePending?: (tool: PendingToolUseInfo) => void;
  onToolResult: (result: ToolResultInfo) => void;
  onSubagentDone?: (info: SubagentDoneInfo) => void;
  onToolOutput: (data: string) => void;
  onToolProgress: (toolName: string, elapsedSeconds: number) => void;
  onCompact: (data: { phase: string; text?: string; summary?: string }) => void;
  onStatus: (text: string | undefined) => void;
  onWarning?: (message: string) => void;
  onRetry?: (retry: { attempt: number; errorType: string; delayMs: number }) => void;
  onPermissionRequest: (data: PermissionRequestEvent) => void;
  onUserQuestion?: (data: { questionId: string; question: string; options?: string[]; multiSelect?: boolean }) => void;
  onToolTimeout: (toolName: string, elapsedSeconds: number) => void;
  onModeChanged: (mode: string) => void;
  onTaskUpdate: (sessionId: string, todos?: Array<{ id: string; content: string; status: string }>) => void;
  onKeepAlive: () => void;
  onError: (accumulated: string) => void;
  onInitMeta?: (meta: {
    tools?: unknown;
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
  onUsage?: (usage: TokenUsage) => void;
  onStopped?: () => void;
  /**
   * Fired when the server emits a `snapshot` meta-event — the first event on
   * every (re)subscribe. The renderer uses it to fully restore stream state
   * (accumulated text, blocks, tool uses, etc.) before live events resume.
   * Never produced by the agent itself.
   */
  onSnapshot?: (snapshot: SessionStreamSnapshot) => void;
}

export function handleSSEEvent(
  event: SSEEvent,
  accumulated: string,
  accumulatedByParent: Map<string, string>,
  callbacks: SSECallbacks,
): string {
  const ptuid = event.parent_tool_use_id;
  const isSubagent = !!ptuid;
  const taskIndex = event.task_index;
  const taskDescription = event.task_description;
  // 多个并行子代理共享同一 ptuid，需要再按 taskIndex 切分累积
  // 普通 Task 工具 taskIndex 为 undefined，key 退化为纯 ptuid
  const subKey = taskIndex === undefined ? ptuid! : `${ptuid}::${taskIndex}`;

  switch (event.type) {
    case 'text': {
      if (isSubagent) {
        const prev = accumulatedByParent.get(subKey) || '';
        const next = prev + event.data;
        accumulatedByParent.set(subKey, next);
        callbacks.onText(next, ptuid, taskIndex, taskDescription);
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
          task_index: taskIndex,
          task_description: taskDescription,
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
          task_index: taskIndex,
          task_description: taskDescription,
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
          task_index: taskIndex,
          task_description: taskDescription,
          metadata: resultData.metadata,
        });
      } catch {
        // skip malformed tool_result data
      }
      return accumulated;
    }

    case 'subagent_done': {
      try {
        const doneData = JSON.parse(event.data);
        callbacks.onSubagentDone?.({
          parent_tool_use_id: doneData.parent_tool_use_id || ptuid!,
          task_index: doneData.task_index ?? taskIndex,
          task_description: doneData.task_description ?? taskDescription,
          status: doneData.status === 'aborted' || doneData.status === 'failed'
            ? doneData.status
            : (doneData.is_error ? 'failed' : 'completed'),
          output: typeof doneData.output === 'string' ? doneData.output : null,
          error: typeof doneData.error === 'string' ? doneData.error : null,
          tools_used: Array.isArray(doneData.tools_used) ? doneData.tools_used : undefined,
          subtype: doneData.subtype || 'success',
          is_error: !!doneData.is_error,
          max_turns_hit: !!doneData.max_turns_hit,
        });
      } catch {
        // skip malformed subagent_done data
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
        if (statusData._internal) {
          return accumulated;
        }
        if (statusData.session_id) {
          callbacks.onStatus(`Connected (${statusData.requested_model || statusData.model || 'agent'})`);
          callbacks.onInitMeta?.({
            tools: statusData.tools,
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
            if (statusData.title === 'Retrying' && typeof statusData.attempt === 'number') {
              callbacks.onRetry?.({
                attempt: statusData.attempt,
                errorType: typeof statusData.error_type === 'string' ? statusData.error_type : 'unknown',
                delayMs: typeof statusData.delay_ms === 'number' ? statusData.delay_ms : 0,
              });
              return '';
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
          usage = toTokenUsage(resultData.usage);
        }
        callbacks.onResult?.(usage);
      } catch {
        // skip
      }
      callbacks.onStatus(undefined);
      return accumulated;
    }

    case 'usage': {
      try {
        const raw = JSON.parse(event.data);
        if (raw && typeof raw === 'object') {
          callbacks.onUsage?.(toTokenUsage(raw));
        }
      } catch {
        // skip malformed usage data
      }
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
        callbacks.onTaskUpdate(taskData.session_id, taskData.todos);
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
      const errorDisplay = buildErrorDisplay(event.data);
      const next = accumulated + '\n\n**Error:** ' + errorDisplay;
      callbacks.onError(next);
      return next;
    }

    case 'done': {
      return accumulated;
    }

    case 'snapshot': {
      // Meta-event handled in consumeSSEStream before reaching here.
      // If a snapshot slips through, treat it as a no-op.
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

  if (!parsed.category || !parsed.userMessage) {
    return data;
  }

  let display = parsed.userMessage as string;
  if (parsed.actionHint) {
    display += `\n\n**What to do:** ${parsed.actionHint}`;
  }
  if (parsed.details) {
    display += `\n\nDetails: ${parsed.details}`;
  }
  const hint = buildDiagnosticHint(parsed.category as string);
  if (hint) {
    display += hint;
  }
  return display;
}
