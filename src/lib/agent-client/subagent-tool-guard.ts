import {
  filterTools,
  getAllBaseTools,
  type AgentOptions,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
} from '@zerone-agent/agent-sdk';

const SPAWN_EXCLUDED_TOOLS = new Set(['Task', 'MultiTask', 'AskUserQuestion', 'TodoWrite']);

export type ToolExecutionGuard = (
  toolName: string,
  input: unknown,
  context: ToolContext,
) => Promise<{ block: true; message: string } | undefined>;

function blockedResult(context: ToolContext, message: string): ToolResult {
  return {
    type: 'tool_result',
    tool_use_id: context.toolUseId ?? '',
    content: [
      `Blocked by PreToolUse hook: ${message}`,
      '',
      'This tool call was blocked before execution. Do not retry the same side effect.',
    ].join('\n'),
    is_error: true,
  };
}

function wrapTool(tool: ToolDefinition, guard: ToolExecutionGuard): ToolDefinition {
  return {
    ...tool,
    call: async (input: unknown, context: ToolContext) => {
      const blocked = await guard(tool.name, input, context);
      if (blocked) return blockedResult(context, blocked.message);
      return tool.call(input, context);
    },
  };
}

/**
 * SDK 4.3.0 spawns child QueryEngines without propagating the root hook
 * registry (spawn-subagent.js builds QueryEngine with `runtime/resolved` only).
 * Install the same PreToolUse guard as overridden custom tools on every
 * subagent definition. The wrappers are pre-filtered to the exact built-in
 * pool the child's capabilities allow (allow-list is not applied to custom
 * tools by the SDK), while preserving ReadOnly metadata for Explore mode.
 */
export function installSubagentToolGuards(agentOptions: AgentOptions, guard: ToolExecutionGuard): void {
  if (!agentOptions.subAgents) return;
  const baseTools = getAllBaseTools();
  for (const definition of Object.values(agentOptions.subAgents)) {
    const caps = definition.capabilities ?? {};
    const allowedBase = filterTools(baseTools, caps.allowedTools, caps.disallowedTools)
      .filter(tool => !SPAWN_EXCLUDED_TOOLS.has(tool.name));
    const guardedBase = allowedBase.map(tool => wrapTool(tool, guard));
    const guardedCustom = (caps.customTools ?? []).map(tool => wrapTool(tool, guard));
    definition.capabilities = {
      ...caps,
      // customTools win dedup over built-in base tools, so same-name wrappers
      // override every allowed built-in tool in the child engine.
      customTools: [...guardedBase, ...guardedCustom],
    };
  }
}
