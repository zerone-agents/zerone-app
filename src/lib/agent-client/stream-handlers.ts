import type {
  Agent,
  SDKAssistantMessage,
  SDKResultMessage,
  SDKPartialMessage,
  SDKSubagentMessage,
  SDKToolResultMessage,
  SDKRetryMessage,
  AgentOptions,
} from '@zerone-agent/agent-sdk';
import type { AgentRuntimeEvent } from '@/types';
import { setCachedMcpStatus, setCachedPlugins } from '../agent-sdk-capabilities';
import { notifyGeneric } from '../telegram-bot';
import { getSdkResultErrorContent, isSdkResultError } from '../error-classifier';
import { formatChatError } from '../chat-error-display';
import type { TelegramNotifyOptions } from '../telegram-bot';
import { logPromptDate } from './diagnostics';
import { getDb } from '../db';
import { recordSessionError } from '../session-store/events';

// SDK 0.8 includes this member in SDKSubagentMessage.event, but does not yet
// re-export its named interface from the package root.
type SDKSubtaskCompletedEvent = Extract<SDKSubagentMessage['event'], { type: 'subtask_completed' }>;

export interface StreamContext {
  enqueue: (event: AgentRuntimeEvent) => void;
  sessionId: string;
  generationId?: string;
  agentRef: { current: Agent | null };
  agentOptions: AgentOptions & { contextWindow?: number };
  providerId: string;
  telegramOpts: TelegramNotifyOptions;
  requestedModel?: string;
}

/** Count tool_use blocks in an assistant message (preserving duplicate IDs). */
export function recordAssistantToolUseCounts(
  content: ReadonlyArray<{ type: string; id?: string }>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const block of content) {
    if (block.type === 'tool_use' && block.id) {
      counts.set(block.id, (counts.get(block.id) ?? 0) + 1);
    }
  }
  return counts;
}

/** Decrement one pending tool_use call count, deleting the entry when it reaches zero. */
export function consumeToolResultCount(
  counts: Map<string, number>,
  toolUseId: string,
): number {
  const remaining = counts.get(toolUseId) ?? 0;
  if (remaining <= 1) counts.delete(toolUseId);
  else counts.set(toolUseId, remaining - 1);
  return counts.size;
}

export function assistantHandler(
  msg: SDKAssistantMessage,
  ctx: StreamContext,
): void {
  for (const block of msg.message.content) {
    if (block.type === 'tool_use') {
      ctx.enqueue({
        type: 'tool_use',
        data: JSON.stringify({
          id: block.id,
          name: block.name,
          input: block.input,
        }),
      });
    }
  }
  ctx.enqueue({
    type: 'status',
    data: JSON.stringify({ _internal: true, type: 'assistant_complete' }),
  });

  if (msg.usage) {
    ctx.enqueue({
      type: 'usage',
      data: JSON.stringify(msg.usage),
    });
  }
}

export function toolResultHandler(
  msg: SDKToolResultMessage,
  ctx: StreamContext,
): void {
  const { tool_use_id, tool_name, output, is_error, metadata } = msg.result;
  ctx.enqueue({
    type: 'tool_result',
    data: JSON.stringify({
      tool_use_id,
      content: output,
      is_error: is_error ?? false,
      metadata,
    }),
  });

  if (tool_name === 'TodoWrite') {
    const meta = metadata as { todos?: Array<{ id?: string; content: string; status: string; priority?: string }> } | undefined;
    if (Array.isArray(meta?.todos)) {
      ctx.enqueue({
        type: 'task_update',
        data: JSON.stringify({
          session_id: ctx.sessionId,
          todos: meta.todos.map((t, i) => ({
            id: String(i),
            content: t.content,
            status: t.status,
          })),
        }),
      });
    }
  }
}

export function partialMessageHandler(
  msg: SDKPartialMessage,
  ctx: StreamContext,
): 'thinking_delta' | undefined {
  if (msg.partial.type === 'text' && msg.partial.text) {
    ctx.enqueue({ type: 'text', data: msg.partial.text });
  } else if (msg.partial.type === 'thinking' && msg.partial.text) {
    ctx.enqueue({ type: 'reasoning', data: msg.partial.text });
    return 'thinking_delta';
  } else if (msg.partial.type === 'tool_use') {
    ctx.enqueue({
      type: 'tool_use_pending',
      data: JSON.stringify({
        tool_name: msg.partial.tool_name,
        tool_use_id: msg.partial.tool_use_id,
      }),
    });
  }
}

export function subagentHandler(msg: SDKSubagentMessage, ctx: StreamContext): void {
  const ptuid = msg.parent_tool_use_id;
  const inner = msg.event;
  // MultiTask 子任务元数据（普通 Task 工具下为 undefined）
  const taskIndex = msg.task_index;
  const taskDescription = msg.task_description;
  if (inner.type === 'partial_message') {
    const p = (inner as SDKPartialMessage).partial;
    if (p.type === 'text' && p.text) {
      ctx.enqueue({ type: 'text', data: p.text, parent_tool_use_id: ptuid, task_index: taskIndex, task_description: taskDescription });
    } else if (p.type === 'thinking' && p.text) {
      ctx.enqueue({ type: 'reasoning', data: p.text, parent_tool_use_id: ptuid, task_index: taskIndex, task_description: taskDescription });
    } else if (p.type === 'tool_use') {
      ctx.enqueue({
        type: 'tool_use_pending',
        data: JSON.stringify({
          tool_name: p.tool_name,
          tool_use_id: p.tool_use_id,
        }),
        parent_tool_use_id: ptuid,
        task_index: taskIndex,
        task_description: taskDescription,
      });
    }
  } else if (inner.type === 'assistant') {
    const assistantMsg = inner as SDKAssistantMessage;
    for (const block of assistantMsg.message.content) {
      if (block.type === 'tool_use') {
        ctx.enqueue({
          type: 'tool_use',
          data: JSON.stringify({ id: block.id, name: block.name, input: block.input }),
          parent_tool_use_id: ptuid,
          task_index: taskIndex,
          task_description: taskDescription,
        });
      }
    }
  } else if (inner.type === 'tool_result') {
    const trMsg = inner as SDKToolResultMessage;
    ctx.enqueue({
      type: 'tool_result',
      data: JSON.stringify({
        tool_use_id: trMsg.result.tool_use_id,
        content: trMsg.result.output,
        is_error: trMsg.result.is_error ?? false,
        metadata: trMsg.result.metadata,
      }),
      parent_tool_use_id: ptuid,
      task_index: taskIndex,
      task_description: taskDescription,
    });
  } else if (inner.type === 'subtask_completed') {
    const completed = inner as SDKSubtaskCompletedEvent;
    // Preserve the app runtime-event contract while forwarding the SDK's authoritative
    // per-subtask completion signal immediately to the renderer.
    ctx.enqueue({
      type: 'subagent_done',
      data: JSON.stringify({
        parent_tool_use_id: ptuid,
        task_index: taskIndex,
        task_description: taskDescription,
        status: completed.status,
        output: completed.output,
        error: completed.error,
        tools_used: completed.toolsUsed,
        max_turns_hit: completed.maxTurnsHit,
        // Kept for clients restoring older snapshots.
        subtype: completed.status === 'failed' ? 'error_during_execution' : 'success',
        is_error: completed.status !== 'completed',
      }),
      parent_tool_use_id: ptuid,
      task_index: taskIndex,
      task_description: taskDescription,
    });
  } else if ((inner as { type: string }).type === 'result') {
    // 子代理结束：发出明确的完成信号，避免客户端「中间空窗期」误判状态。
    // SDK 的 result.subtype 取值：'success' | 'error_max_turns' | 'error_during_execution' 等。
    // 注：SDKSubagentMessage.event 联合类型未显式包含 'result'，但 multi-task.ts 实际会透传，
    // 故这里用结构化断言而非 SDKResultMessage 类型守卫。
    const resultMsg = inner as unknown as SDKResultMessage;
    const subtype = resultMsg.subtype || 'success';
    const isError = subtype.startsWith('error') && subtype !== 'error_max_turns';
    ctx.enqueue({
      type: 'subagent_done',
      data: JSON.stringify({
        parent_tool_use_id: ptuid,
        task_index: taskIndex,
        task_description: taskDescription,
        subtype,
        is_error: isError,
        max_turns_hit: subtype === 'error_max_turns',
      }),
      parent_tool_use_id: ptuid,
      task_index: taskIndex,
      task_description: taskDescription,
    });
  }
}

export function compactHandler(msg: { type: 'compact'; phase: string; text?: string; summary?: string; error?: string }, ctx: StreamContext): void {
  ctx.enqueue({
    type: 'compact',
    data: JSON.stringify({
      phase: msg.phase === 'end' && msg.error ? 'failed' : msg.phase,
      text: msg.text,
      summary: msg.summary,
      error: msg.error,
      ...(msg.phase === 'end' && !msg.error && !msg.summary?.trim() ? { compacted: false } : {}),
    }),
  });
}

export function systemHandler(
  message: unknown,
  ctx: StreamContext,
): void {
  const sysMsg = message as {
    type: 'system';
    subtype?: string;
    session_id?: string;
    model?: string;
    tools?: unknown;
  };
  if (!('subtype' in sysMsg)) return;

  if (sysMsg.subtype === 'init') {
    const initMsg = sysMsg as typeof sysMsg & {
      skills?: unknown;
      plugins?: Array<{ name: string; path: string }>;
      mcp_servers?: unknown;
      output_style?: string;
      system_prompt?: string;
    };
    logPromptDate(ctx.sessionId, ctx.generationId, initMsg.system_prompt);
    if (process.env.NODE_ENV === 'development') {
      console.log(`[sdk-init:${sysMsg.session_id ?? ctx.sessionId}]`, {
        model: sysMsg.model,
        tools: sysMsg.tools,
        mcpServers: Object.keys(ctx.agentOptions.mcpServers || {}),
      });
      console.log(`[system-prompt:start:${sysMsg.session_id ?? ctx.sessionId}]`);
      console.log(initMsg.system_prompt ?? '');
      console.log(`[system-prompt:end:${sysMsg.session_id ?? ctx.sessionId}]`);
    }
    const toolNames = Array.isArray(sysMsg.tools)
      ? (sysMsg.tools as unknown[]).filter((tool): tool is string => typeof tool === 'string')
      : [];
    const mcpToolNames = toolNames.filter((tool) => tool.startsWith('mcp__'));
    const mcpLinks = ((ctx.agentRef.current as unknown as {
      mcpLinks?: Array<{ name: string; status: string; tools?: unknown[] }>;
    })?.mcpLinks || []);
    const mcpStatus = Object.keys(ctx.agentOptions.mcpServers || {}).map((name) => {
      const prefix = `mcp__${name}__`;
      const link = mcpLinks.find((item) => item.name === name);
      const toolCount = link?.tools?.length ?? mcpToolNames.filter((tool) => tool.startsWith(prefix)).length;
      return {
        name,
        status: link?.status === 'error' ? 'failed' : (link?.status || (toolCount > 0 ? 'connected' : 'pending')),
        toolCount,
      };
    });
    setCachedMcpStatus(ctx.providerId, mcpStatus);
    ctx.enqueue({
      type: 'status',
      data: JSON.stringify({
        session_id: sysMsg.session_id,
        model: sysMsg.model,
        requested_model: ctx.requestedModel,
        tools: sysMsg.tools,
        skills: initMsg.skills,
        plugins: initMsg.plugins,
        mcp_servers: initMsg.mcp_servers,
        output_style: initMsg.output_style,
      }),
    });

    setCachedPlugins(ctx.providerId, Array.isArray(initMsg.plugins) ? initMsg.plugins : []);
  } else if (sysMsg.subtype === 'compact_boundary') {
    const boundaryMsg = sysMsg as typeof sysMsg & { summary?: string };
    ctx.enqueue({
      type: 'compact',
      data: JSON.stringify({
        phase: 'boundary',
        summary: boundaryMsg.summary,
      }),
    });
  } else if (sysMsg.subtype === 'task_notification') {
    const taskMsg = sysMsg as typeof sysMsg & {
      status: string; message?: string; task_id: string;
    };
    const title = taskMsg.status === 'completed' ? 'Task completed' : `Task ${taskMsg.status}`;
    ctx.enqueue({
      type: 'status',
      data: JSON.stringify({
        notification: true,
        title,
        message: taskMsg.message || '',
      }),
    });
    notifyGeneric(title, taskMsg.message || '', ctx.telegramOpts).catch(() => { });
  } else if (sysMsg.subtype === 'skills_updated') {
    const skillsMsg = sysMsg as typeof sysMsg & {
      skills?: string[];
      added?: string[];
      removed?: string[];
    };
    ctx.enqueue({
      type: 'status',
      data: JSON.stringify({
        type: 'skills_updated',
        skills: skillsMsg.skills,
        added: skillsMsg.added,
        removed: skillsMsg.removed,
      }),
    });
  } else if (sysMsg.subtype === 'warning') {
    ctx.enqueue({
      type: 'status',
      data: JSON.stringify({
        notification: true,
        title: 'Warning',
        message: (sysMsg as unknown as { message: string }).message,
      }),
    });
  } else if (sysMsg.subtype === 'retry') {
    const retryMsg = sysMsg as SDKRetryMessage;
    ctx.enqueue({
      type: 'status',
      data: JSON.stringify({
        notification: true,
        title: 'Retrying',
        attempt: retryMsg.attempt,
        error_type: retryMsg.error_type,
        delay_ms: retryMsg.delay_ms,
      }),
    });
  }
}

export function resultHandler(msg: SDKResultMessage, ctx: StreamContext): void {
  ctx.enqueue({
    type: 'result',
    data: JSON.stringify({
      subtype: msg.subtype,
      is_error: msg.is_error,
      num_turns: msg.num_turns,
      duration_ms: msg.duration_ms,
      session_id: msg.session_id,
      usage: msg.usage,
      errors: msg.errors,
      error_type: msg.error_type,
      truncated: msg.truncated,
    }),
  });
  if (isSdkResultError(msg)) {
    const rawError = getSdkResultErrorContent(msg);
    // Persist failure/truncation evidence immediately when the SDK result
    // arrives, before terminal write or normal stream settlement. A crash
    // between terminal write and collector settlement must still route manual.
    try {
      if (ctx.sessionId && ctx.generationId) {
        const detail = msg.truncated ? `truncated: ${rawError}` : rawError;
        recordSessionError(getDb(), ctx.sessionId, ctx.generationId, detail || `SDK result ${msg.subtype}`);
      }
    } catch { /* best effort durable failure evidence */ }
    const errTitle = 'Conversation error';
    const errMsg = formatChatError(rawError);
    ctx.enqueue({
      type: 'status',
      data: JSON.stringify({ notification: true, title: errTitle, message: errMsg }),
    });
    notifyGeneric(errTitle, errMsg, ctx.telegramOpts).catch(() => { });
  }
}

export function keepAliveHandler(ctx: StreamContext): void {
  ctx.enqueue({ type: 'keep_alive', data: '' });
}
