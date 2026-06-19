import type {
  Agent,
  SDKAssistantMessage,
  SDKResultMessage,
  SDKPartialMessage,
  SDKSubagentMessage,
  AgentOptions,
} from '@zerone-agent/open-agent-sdk';
import type { SSEEvent } from '@/types';
import { setCachedMcpStatus, setCachedPlugins } from '../agent-sdk-capabilities';
import { notifyGeneric } from '../telegram-bot';
import { isSdkResultError } from '../error-classifier';
import type { TelegramNotifyOptions } from '../telegram-bot';

export interface StreamContext {
  enqueue: (event: SSEEvent) => void;
  sessionId: string;
  agentRef: { current: Agent | null };
  agentOptions: AgentOptions & { contextWindow?: number };
  providerId: string;
  telegramOpts: TelegramNotifyOptions;
  requestedModel?: string;
}

export function assistantHandler(
  msg: SDKAssistantMessage,
  ctx: StreamContext,
  pendingTodoWrites: Map<string, Array<{ content: string; status: string }>>,
): void {
  console.log('[agent-client] Received assistant message, blocks:', msg.message.content.map(b => ({
    type: b.type,
    text: (b as { text?: string }).text?.slice(0, 100),
    thinking: (b as { thinking?: string }).thinking?.slice(0, 100),
    name: (b as { name?: string }).name,
  })));

  for (const block of msg.message.content) {
    if (block.type === 'tool_use') {
      console.log('[agent-client] Tool use:', {
        id: block.id,
        name: block.name,
        input: block.input,
      });
      ctx.enqueue({
        type: 'tool_use',
        data: JSON.stringify({
          id: block.id,
          name: block.name,
          input: block.input,
        }),
      });

      if (block.name === 'TodoWrite') {
        try {
          const toolInput = block.input as {
            todos?: Array<{ content: string; status: string }>;
          };
          if (toolInput?.todos && Array.isArray(toolInput.todos)) {
            pendingTodoWrites.set(block.id, toolInput.todos);
          }
        } catch (e) {
          console.warn('[agent-client] Failed to parse TodoWrite input:', e);
        }
      }
    }
  }

  if (msg.usage) {
    ctx.enqueue({
      type: 'usage',
      data: JSON.stringify(msg.usage),
    });
  }
}

export function toolResultHandler(
  msg: { type: 'tool_result'; result: { tool_use_id: string; tool_name: string; output: string } },
  ctx: StreamContext,
  pendingTodoWrites: Map<string, Array<{ content: string; status: string }>>,
): void {
  const { tool_use_id, output } = msg.result;
  console.log('[agent-client] Tool result:', {
    tool_use_id,
    tool_name: msg.result.tool_name,
    output: output?.slice(0, 200),
  });
  ctx.enqueue({
    type: 'tool_result',
    data: JSON.stringify({
      tool_use_id,
      content: output,
      is_error: false,
    }),
  });

  if (pendingTodoWrites.has(tool_use_id)) {
    const todos = pendingTodoWrites.get(tool_use_id)!;
    pendingTodoWrites.delete(tool_use_id);
    ctx.enqueue({
      type: 'task_update',
      data: JSON.stringify({
        session_id: ctx.sessionId,
        todos: todos.map((t, i) => ({
          id: String(i),
          content: t.content,
          status: t.status,
        })),
      }),
    });
  }
}

export function partialMessageHandler(msg: SDKPartialMessage, ctx: StreamContext): void {
  if (msg.partial.type === 'text' && msg.partial.text) {
    ctx.enqueue({ type: 'text', data: msg.partial.text });
  } else if (msg.partial.type === 'thinking' && msg.partial.text) {
    ctx.enqueue({ type: 'reasoning', data: msg.partial.text });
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
  if (inner.type === 'partial_message') {
    const p = (inner as SDKPartialMessage).partial;
    if (p.type === 'text' && p.text) {
      ctx.enqueue({ type: 'text', data: p.text, parent_tool_use_id: ptuid });
    } else if (p.type === 'thinking' && p.text) {
      ctx.enqueue({ type: 'reasoning', data: p.text, parent_tool_use_id: ptuid });
    } else if (p.type === 'tool_use') {
      ctx.enqueue({
        type: 'tool_use_pending',
        data: JSON.stringify({
          tool_name: p.tool_name,
          tool_use_id: p.tool_use_id,
        }),
        parent_tool_use_id: ptuid,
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
        });
      }
    }
  } else if (inner.type === 'tool_result') {
    const trMsg = inner as { type: 'tool_result'; result: { tool_use_id: string; tool_name: string; output: string } };
    ctx.enqueue({
      type: 'tool_result',
      data: JSON.stringify({ tool_use_id: trMsg.result.tool_use_id, content: trMsg.result.output, is_error: false }),
      parent_tool_use_id: ptuid,
    });
  }
}

export function compactHandler(msg: { type: 'compact'; phase: string; text?: string; summary?: string }, ctx: StreamContext): void {
  ctx.enqueue({
    type: 'compact',
    data: JSON.stringify({
      phase: msg.phase,
      text: msg.text,
      summary: msg.summary,
    }),
  });
}

export function systemHandler(
  message: unknown,
  ctx: StreamContext,
): void {
  console.log('[agent-client] system message:', message);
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
    };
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
    console.log('[agent-client] system init mcp tools', {
      toolCount: mcpToolNames.length,
      toolNames: mcpToolNames,
      statuses: mcpStatus,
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
  }
}

export function resultHandler(msg: SDKResultMessage, ctx: StreamContext): void {
  console.log('[agent-client] Received result (fields):', {
    subtype: msg.subtype,
    is_error: msg.is_error,
    num_turns: msg.num_turns,
    hasResult: !!msg.result,
    resultPreview: msg.result?.slice(0, 100),
    resultKeys: Object.keys(msg),
    usage: msg.usage,
    model_usage: msg.model_usage,
    errors: msg.errors,
  });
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
    }),
  });
  if (isSdkResultError(msg)) {
    const errTitle = 'Conversation error';
    const errDetail = msg.errors?.join('\n') || '';
    const errMsg = errDetail || msg.subtype || 'The conversation ended with an error';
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
